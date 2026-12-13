// Staff roundups name only enrolled, current scholars (countsInStaffRoundup):
// never an Extended Education guest, a visitor, a withdrawn scholar or the
// test account. The end-of-day posts,
// the day's wonders and the weekly write-ups pin this in their own test files;
// this file covers the class activity updates and the weekly Math skills
// roster. Every person here is made up.
import { convexTest, type TestConvex } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { TEST_ACCOUNT_IDS } from "../lib/testAccounts";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

type T = TestConvex<typeof schema>;


/**
 * One class of five: Ava counts, Ben is withdrawn, Cy is the test account,
 * Dee is an Extended Education guest and Eli is on a visit day. (Real groups
 * refuse a guest unless they include program guests; the roundup rule must
 * not lean on that. A visitor may sit in a regular class.)
 */
async function seedClass(t: T, groupType?: string) {
  return await t.run(async (ctx) => {
    const institutionId = await ctx.db.insert("institutions", {
      name: "Kestrel Academy",
      slug: "kestrel",
      kind: "school",
    });
    const teacherId = await ctx.db.insert("users", {
      name: "Fictional Teacher",
      username: "fictional-teacher",
      role: "teacher",
    });
    const scholar = (
      name: string,
      extra: {
        withdrawnOn?: string;
        enrollmentStanding?: "program_guest" | "visitor";
      } = {},
    ) =>
      ctx.db.insert("users", {
        name,
        username: name.toLowerCase().replace(/\s+/g, "-"),
        role: "scholar",
        institutionId,
        ...extra,
      });
    const avaId = await scholar("Ava Fictional");
    const benId = await scholar("Ben Fictional", { withdrawnOn: "2026-11-14" });
    const cyId = await scholar("Cy Fictional");
    const deeId = await scholar("Dee Fictional", {
      enrollmentStanding: "program_guest",
    });
    const eliId = await scholar("Eli Fictional", {
      enrollmentStanding: "visitor",
    });
    const groupId = await ctx.db.insert("scholarGroups", {
      teacherId,
      institutionId,
      name: "Fireflies",
      scholarIds: [avaId, benId, cyId, deeId, eliId],
      slackChannelId: "C_FIREFLIES",
      ...(groupType ? { type: groupType } : {}),
    });
    return { institutionId, groupId, avaId, benId, cyId, deeId, eliId };
  });
}

/** Runs `body` with `id` marked as the test account (convex-test can't seed a fixed id). */
async function asTestAccount<R>(id: Id<"users">, body: () => Promise<R>) {
  const testAccounts = TEST_ACCOUNT_IDS as Set<string>;
  testAccounts.add(id);
  try {
    return await body();
  } finally {
    testAccounts.delete(id);
  }
}

describe("class activity updates", () => {
  test("queue a line for an enrolled scholar, nothing for a guest, a visitor, a withdrawn scholar or the test account", async () => {
    const t = convexTest(schema, modules);
    const { avaId, benId, cyId, deeId, eliId } = await seedClass(t);

    await asTestAccount(cyId, async () => {
      for (const [scholarId, name] of [
        [avaId, "Ava"],
        [benId, "Ben"],
        [cyId, "Cy"],
        [deeId, "Dee"],
        [eliId, "Eli"],
      ] as const) {
        await t.mutation(internal.slackNotifications.notifyScholarEvent, {
          scholarId,
          text: `*${name}* completed *Tide pools*`,
        });
      }
    });

    const queued = await t.run((ctx) =>
      ctx.db.query("slackNotificationQueue").collect(),
    );
    expect(queued.map((row) => row.text)).toEqual([
      "*Ava* completed *Tide pools*",
    ]);
  });
});

