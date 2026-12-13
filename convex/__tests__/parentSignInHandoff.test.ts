import { convexTest, type TestConvex } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { makeWorld, type World } from "./factories/world";
import { grantInstitutionMembership } from "./institutionTestHelpers";
import { PARENT_SIGN_IN_REFUSAL } from "../lib/auth";
import { PARENT_EMAIL_CHANGE_REFUSAL, PARENT_LINK_REFUSAL } from "../parents";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

// Why this file: an operations-only staffer (`school:operations`, no teacher
// role) administers parent accounts but may not read a child's learning
// record. Whoever holds a parent's sign-in reads that record as the parent
// (portfolio, reports, Math Skills, Reading & writing), so these tests pin
// that operations staff never get one for an existing guardian, while
// teachers and admins keep the copy-a-link path and operations staff keep the
// emailed invite.

type T = TestConvex<typeof schema>;

const escape = (text: string) =>
  new RegExp(text.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
const refusal = escape(PARENT_SIGN_IN_REFUSAL);
const emailRefusal = escape(PARENT_EMAIL_CHANGE_REFUSAL);
const linkRefusal = escape(PARENT_LINK_REFUSAL);

async function setup() {
  const t = convexTest(schema, modules);
  const world = await makeWorld(t, { schools: 2, scholarsPerSchool: 2 });
  const school = world.schools[0];
  const parent = school.parents[0];
  await t.run((ctx) =>
    ctx.db.patch(parent.id, {
      email: "avery.stone@example.com",
      emailVerificationTime: Date.now(),
    }),
  );
  return { t, world, school, parent };
}

async function tokenCount(t: T, userId: Id<"users">) {
  return await t.run(async (ctx) =>
    (
      await ctx.db
        .query("enrollmentTokens")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect()
    ).length,
  );
}

async function issueAndCheck(
  t: T,
  as: Awaited<ReturnType<World["as"]["staffOf"]>>,
  parentId: Id<"users">,
) {
  const { token, path } = await as.mutation(api.enrollment.issueParentEnrollLink, {
    parentId,
  });
  expect(path).toBe(`/enroll?token=${encodeURIComponent(token)}`);
  // The link works: the /enroll page would render the passkey ceremony for it.
  const info = await t.query(api.enrollment.tokenInfo, { token });
  expect(info).toMatchObject({ ceremony: "passkey" });
}

describe("a parent's sign-in link stays with people who can read the child's record", () => {
  test("an operations-only staffer can't get one for an existing guardian, in the app or on Slack", async () => {
    const { t, world, school, parent } = await setup();
    const asOps = await world.as.staffOf(school, "staff");

    await expect(
      asOps.mutation(api.enrollment.issueParentEnrollLink, { parentId: parent.id }),
    ).rejects.toThrow(refusal);

    const slack = await t.mutation(internal.slackAdminOps.issueParentEnrollLink, {
      callerUserId: school.ops.id,
      parentName: parent.name,
    });
    expect(slack).toEqual({ ok: false, message: PARENT_SIGN_IN_REFUSAL });

    // Nothing was minted that a later step could hand over.
    expect(await tokenCount(t, parent.id)).toBe(0);
    // And the parent portal itself stays closed to them.
    await expect(
      asOps.query(api.parents.childSummary, { scholarId: parent.children[0].id }),
    ).rejects.toThrow(/not a guardian/i);
  });

  test("the operations staffer still gets the parent signed in: the invite goes to the email on file", async () => {
    const { t, world, school, parent } = await setup();
    const asOps = await world.as.staffOf(school, "staff");
    const res = await asOps.mutation(api.parents.sendClaimInvite, {
      parentId: parent.id,
    });
    expect(res).toEqual({ sent: true, email: "avery.stone@example.com" });
    const scheduled = await t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect(),
    );
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].args[0]).toMatchObject({ email: "avery.stone@example.com" });
  });

  test("teachers, school admins and platform admins still get a working link", async () => {
    const { t, world, school, parent } = await setup();
    await issueAndCheck(t, await world.as.staffOf(school, "teacher"), parent.id);
    await issueAndCheck(t, await world.as.staffOf(school, "school_admin"), parent.id);
    await issueAndCheck(t, await world.as.platformAdmin(), parent.id);

    const slack = await t.mutation(internal.slackAdminOps.issueParentEnrollLink, {
      callerUserId: school.teacher.id,
      parentName: parent.name,
    });
    expect(slack.ok).toBe(true);
  });

  test("a teacher who can't read every linked child doesn't get the link", async () => {
    const { t, world, school, parent } = await setup();
    // The same parent also has a child at the other school.
    const otherChild = world.schools[1].scholars[0];
    await t.run((ctx) =>
      ctx.db.insert("guardianships", {
        parentUserId: parent.id,
        scholarUserId: otherChild.id,
        createdBy: parent.id,
      }),
    );
    const asTeacher = await world.as.staffOf(school, "teacher");
    await expect(
      asTeacher.mutation(api.enrollment.issueParentEnrollLink, { parentId: parent.id }),
    ).rejects.toThrow(refusal);
    expect(await tokenCount(t, parent.id)).toBe(0);
    // A platform admin reads both children, so they still can.
    await issueAndCheck(t, await world.as.platformAdmin(), parent.id);
  });
});

describe("a parent's sign-in email can't be moved by someone who can't read the child's record", () => {
  async function emailOf(t: T, userId: Id<"users">) {
    return await t.run(async (ctx) => (await ctx.db.get(userId))?.email);
  }

  test("an operations-only staffer can edit contact details but not the email", async () => {
    const { t, world, school, parent } = await setup();
    const asOps = await world.as.staffOf(school, "staff");

    await expect(
      asOps.mutation(api.parents.updateParent, {
        parentId: parent.id,
        email: "sloane.personal@example.com",
      }),
    ).rejects.toThrow(emailRefusal);
    expect(await emailOf(t, parent.id)).toBe("avery.stone@example.com");

    // The edit form always resends the unchanged email; that still saves.
    await asOps.mutation(api.parents.updateParent, {
      parentId: parent.id,
      email: " Avery.Stone@example.com ",
      phone: "808-555-0142",
    });
    const after = await t.run((ctx) => ctx.db.get(parent.id));
    expect(after?.email).toBe("avery.stone@example.com");
    expect(after?.phone).toBe("808-555-0142");
  });

  test("unlinking first doesn't open the email to them", async () => {
    const { t, world, school, parent } = await setup();
    const asOps = await world.as.staffOf(school, "staff");
    await asOps.mutation(api.parents.unlinkGuardian, {
      parentId: parent.id,
      scholarId: parent.children[0].id,
    });
    await expect(
      asOps.mutation(api.parents.updateParent, {
        parentId: parent.id,
        email: "sloane.personal@example.com",
      }),
    ).rejects.toThrow();
    expect(await emailOf(t, parent.id)).toBe("avery.stone@example.com");
  });

  test("teachers, school admins and platform admins can change it", async () => {
    const { t, world, school, parent } = await setup();
    const changes: [Awaited<ReturnType<World["as"]["staffOf"]>>, string][] = [
      [await world.as.staffOf(school, "teacher"), "avery.new@example.com"],
      [await world.as.staffOf(school, "school_admin"), "avery.newer@example.com"],
      [await world.as.platformAdmin(), "avery.newest@example.com"],
    ];
    for (const [as, email] of changes) {
      await as.mutation(api.parents.updateParent, { parentId: parent.id, email });
      expect(await emailOf(t, parent.id)).toBe(email);
    }
  });

  test("contact details still save for a guardian with no email on file", async () => {
    // A parent can clear their own email; the locked edit form then sends none.
    const { t, world, school, parent } = await setup();
    await t.run((ctx) =>
      ctx.db.patch(parent.id, { email: undefined, emailVerificationTime: undefined }),
    );
    const asOps = await world.as.staffOf(school, "staff");
    await asOps.mutation(api.parents.updateParent, {
      parentId: parent.id,
      phone: "808-555-0177",
    });
    const after = await t.run((ctx) => ctx.db.get(parent.id));
    expect(after?.phone).toBe("808-555-0177");
    expect(after?.email ?? null).toBeNull();
  });

  test("staff at two schools can manage a parent at either one, not only their home school", async () => {
    const { t, world, school } = await setup();
    const otherSchool = world.schools[1];
    const otherParent = otherSchool.parents[0];
    await t.run((ctx) =>
      ctx.db.patch(otherParent.id, {
        email: "rowan.ellis@example.com",
        emailVerificationTime: Date.now(),
      }),
    );
    // Home stays the first (primary) school; the second membership adds one.
    await grantInstitutionMembership(t, school.teacher.id, otherSchool.id, "teacher");
    const asTeacher = await world.as.staffOf(school, "teacher");

    await asTeacher.mutation(api.parents.updateParent, {
      parentId: otherParent.id,
      phone: "808-555-0188",
    });
    expect(
      await t.run(async (ctx) => (await ctx.db.get(otherParent.id))?.phone),
    ).toBe("808-555-0188");
    await expect(
      asTeacher.mutation(api.parents.sendClaimInvite, { parentId: otherParent.id }),
    ).resolves.toMatchObject({ sent: true, email: "rowan.ellis@example.com" });
    await issueAndCheck(t, asTeacher, otherParent.id);
  });

  test("another school's staff can't edit the parent at all", async () => {
    const { t, world, parent } = await setup();
    const asOtherTeacher = await world.as.staffOf(world.schools[1], "teacher");
    await expect(
      asOtherTeacher.mutation(api.parents.updateParent, {
        parentId: parent.id,
        phone: "808-555-0199",
      }),
    ).rejects.toThrow(/parent not found/i);
    expect(await t.run(async (ctx) => (await ctx.db.get(parent.id))?.phone ?? null)).toBeNull();
  });
});

describe("only someone who can read the child's record links a parent to them", () => {
  async function linkExists(
    t: T,
    parentId: Id<"users">,
    scholarId: Id<"users">,
  ) {
    return await t.run(async (ctx) =>
      !!(await ctx.db
        .query("guardianships")
        .withIndex("by_pair", (q) =>
          q.eq("parentUserId", parentId).eq("scholarUserId", scholarId),
        )
        .first()),
    );
  }

  test("an operations-only staffer can't add a made-up parent or link an existing one", async () => {
    const { t, world, school, parent } = await setup();
    const asOps = await world.as.staffOf(school, "staff");
    const child = school.scholars[0];
    const sibling = school.scholars[1];

    await expect(
      asOps.mutation(api.parents.createParent, {
        name: "Sloane Kahale",
        email: "sloane.personal@example.com",
        scholarIds: [child.id],
      }),
    ).rejects.toThrow(linkRefusal);
    const made = await t.run((ctx) =>
      ctx.db
        .query("users")
        .withIndex("by_email", (q) => q.eq("email", "sloane.personal@example.com"))
        .first(),
    );
    expect(made).toBeNull();

    await expect(
      asOps.mutation(api.parents.linkGuardian, {
        parentId: parent.id,
        scholarId: sibling.id,
      }),
    ).rejects.toThrow(linkRefusal);
    expect(await linkExists(t, parent.id, sibling.id)).toBe(false);

    // Unlinking only takes access away, so it stays open to them.
    await asOps.mutation(api.parents.unlinkGuardian, {
      parentId: parent.id,
      scholarId: child.id,
    });
    expect(await linkExists(t, parent.id, child.id)).toBe(false);
  });

  test("teachers, school admins and platform admins add and link parents", async () => {
    const { t, world, school, parent } = await setup();
    const [first, second] = school.scholars;
    const callers = [
      await world.as.staffOf(school, "teacher"),
      await world.as.staffOf(school, "school_admin"),
      await world.as.platformAdmin(),
    ];
    for (const [i, as] of callers.entries()) {
      const { parentId } = await as.mutation(api.parents.createParent, {
        name: `Fixture Guardian ${i}`,
        email: `guardian${i}@example.com`,
        scholarIds: [first.id],
      });
      expect(await linkExists(t, parentId, first.id)).toBe(true);
    }
    await callers[0].mutation(api.parents.linkGuardian, {
      parentId: parent.id,
      scholarId: second.id,
    });
    expect(await linkExists(t, parent.id, second.id)).toBe(true);
  });
});
