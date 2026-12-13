// Filing a scan from the upload queue stays inside one school: the caller
// must reach the scan, and the assignment must belong to the scan's school.
import { convexTest, type TestConvex } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { makeWorld, type WorldSchool } from "./factories/world";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

async function seedAssignment(
  t: TestConvex<typeof schema>,
  school: WorldSchool,
  title: string,
) {
  return await t.run((ctx) =>
    ctx.db.insert("assignments", {
      teacherId: school.teacher.id,
      title,
      scholarIds: [school.scholars[0].id],
      startedAt: Date.now(),
    }),
  );
}

async function seedInboxScan(
  t: TestConvex<typeof schema>,
  school: WorldSchool,
  attributeTo?: Id<"users">,
) {
  return await t.run(async (ctx) => {
    const itemId = await ctx.db.insert("portfolioItems", {
      institutionId: school.id,
      scholarId: attributeTo,
      title: "Inbox scan",
      source: "google_drive",
      matchStatus: attributeTo ? "confirmed" : "unmatched",
      assignmentStatus: "unresolved",
      processingStatus: "ready",
      familyVisibility: "staff_only",
    });
    if (attributeTo) {
      await ctx.db.insert("portfolioAttributions", {
        portfolioItemId: itemId,
        scholarId: attributeTo,
        attributedAt: Date.now(),
      });
    }
    return itemId;
  });
}

describe("portfolio filing — one school", () => {
  test("a teacher can't file another school's inbox scan", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, { parentsPerSchool: 0 });
    const [schoolA, schoolB] = world.schools;
    const itemId = await seedInboxScan(t, schoolA);
    const ownAssignmentId = await seedAssignment(t, schoolB, "B's unit");
    const asTeacherB = await world.as.staffOf(schoolB);

    await expect(
      asTeacherB.mutation(api.portfolio.setAssignment, { itemId }),
    ).rejects.toThrow(/outside your school/i);
    await expect(
      asTeacherB.mutation(api.portfolio.setAssignment, {
        itemId,
        assignmentId: ownAssignmentId,
      }),
    ).rejects.toThrow(/outside your school/i);
    await expect(
      asTeacherB.mutation(api.portfolio.setAssignments, {
        itemIds: [itemId],
        assignmentId: ownAssignmentId,
      }),
    ).rejects.toThrow(/outside your school/i);
    expect(await t.run((ctx) => ctx.db.get(itemId))).toMatchObject({
      assignmentStatus: "unresolved",
      familyVisibility: "staff_only",
    });
  });

  test("a scan can't be filed to another school's assignment", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, { parentsPerSchool: 0 });
    const [schoolA, schoolB] = world.schools;
    const itemId = await seedInboxScan(t, schoolA, schoolA.scholars[0].id);
    const otherAssignmentId = await seedAssignment(t, schoolB, "B's unit");
    const asTeacherA = await world.as.staffOf(schoolA);
    const asPlatformAdmin = await world.as.platformAdmin();

    // A teacher doesn't run the other school's assignments at all.
    await expect(
      asTeacherA.mutation(api.portfolio.setAssignment, {
        itemId,
        assignmentId: otherAssignmentId,
      }),
    ).rejects.toThrow(/isn't at a school you run/i);
    await expect(
      asTeacherA.mutation(api.portfolio.setAssignments, {
        itemIds: [itemId],
        assignmentId: otherAssignmentId,
      }),
    ).rejects.toThrow(/isn't at a school you run/i);
    // Someone who runs both schools still can't cross them, including on an
    // older row with no school of its own.
    await expect(
      asPlatformAdmin.mutation(api.portfolio.setAssignment, {
        itemId,
        assignmentId: otherAssignmentId,
      }),
    ).rejects.toThrow(/another school/i);
    await t.run((ctx) => ctx.db.patch(itemId, { institutionId: undefined }));
    await expect(
      asPlatformAdmin.mutation(api.portfolio.setAssignment, {
        itemId,
        assignmentId: otherAssignmentId,
      }),
    ).rejects.toThrow(/another school/i);
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.assignmentId).toBe(
      undefined,
    );
  });

  test("a teacher files her own school's scans as before", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, { parentsPerSchool: 0 });
    const [schoolA] = world.schools;
    const unattributedId = await seedInboxScan(t, schoolA);
    const attributedId = await seedInboxScan(t, schoolA, schoolA.scholars[0].id);
    const assignmentId = await seedAssignment(t, schoolA, "A's unit");
    const asTeacherA = await world.as.staffOf(schoolA);

    await asTeacherA.mutation(api.portfolio.setAssignment, {
      itemId: unattributedId,
    });
    await asTeacherA.mutation(api.portfolio.setAssignments, {
      itemIds: [attributedId],
      assignmentId,
    });
    expect(
      (await t.run((ctx) => ctx.db.get(unattributedId)))?.assignmentStatus,
    ).toBe("none");
    expect((await t.run((ctx) => ctx.db.get(attributedId)))?.assignmentId).toBe(
      assignmentId,
    );
  });
});
