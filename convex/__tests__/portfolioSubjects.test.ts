import { convexTest } from "convex-test";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { classSubjectKey } from "../lib/classResolver";
import { normalizeSegments } from "../lib/pdfSegments";
import { scanSubjectFrom, subjectListText } from "../lib/scanSubject";
import { makeWorld, type World, type WorldSchool } from "./factories/world";
import "../portfolioActions";

// A scan's own subject (portfolioItems.subject): picked at intake from the
// school's class names, settable in the upload queue, and used by the family
// portfolio for work with no assignment.

const modelReply = vi.hoisted(() =>
  vi.fn(async () => ({
    content: [{ type: "text", text: '{"subject":"Mathematics"}' }],
    stop_reason: "end_turn",
    usage: { input_tokens: 5, output_tokens: 7 },
  })),
);
vi.mock("@anthropic-ai/sdk", () => {
  class FakeAnthropic {
    messages = { create: modelReply };
  }
  return { default: FakeAnthropic, Anthropic: FakeAnthropic };
});

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const NOW = Date.parse("2026-11-10T08:00:00-10:00");
const DAY = 86_400_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  modelReply.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type T = ReturnType<typeof convexTest>;

/** A term covering NOW with one class per subject at `school`. */
async function timetable(t: T, school: WorldSchool, subjects: string[]) {
  await t.run(async (ctx) => {
    const periodId = await ctx.db.insert("reportingPeriods", {
      institutionId: school.id,
      label: "Fall",
      startsAt: NOW - 60 * DAY,
      endsAt: NOW + 60 * DAY,
      status: "open",
    });
    const groupId = await ctx.db.insert("scholarGroups", {
      institutionId: school.id,
      teacherId: school.teacher.id,
      name: "Honu",
      scholarIds: school.scholars.map((s) => s.id),
    });
    for (const subject of subjects) {
      await ctx.db.insert("classes", {
        institutionId: school.id,
        periodId,
        groupId,
        subject,
        subjectKey: classSubjectKey(subject),
        meetings: [],
      });
    }
  });
}

/** A filed, family-shared PDF scan for the school's first scholar. A PDF
 *  needs no media consent, so the family read turns on filing alone. */
async function seedScan(
  t: T,
  school: WorldSchool,
  fields: {
    title: string;
    subject?: string;
    assignmentStatus?: "unresolved" | "confirmed" | "none";
    assignmentId?: Id<"assignments">;
    fileMimeType?: string;
    institutionId?: Id<"institutions"> | null;
  },
) {
  const scholarId = school.scholars[0].id;
  return await t.run(async (ctx) => {
    const fileStorageId = await ctx.storage.store(
      new Blob(["%PDF-1.4"], { type: "application/pdf" }),
    );
    const { institutionId, ...rest } = fields;
    const itemId = await ctx.db.insert("portfolioItems", {
      scholarId,
      source: "google_drive",
      fileMimeType: "application/pdf",
      fileStorageId,
      matchStatus: "confirmed",
      processingStatus: "ready",
      assignmentStatus: "none",
      familyVisibility: "attributed_families",
      ...(institutionId === null ? {} : { institutionId: institutionId ?? school.id }),
      ...rest,
    });
    await ctx.db.insert("portfolioAttributions", {
      portfolioItemId: itemId,
      scholarId,
      attributedAt: Date.now(),
    });
    return itemId;
  });
}

async function familyView(t: T, world: World, school: WorldSchool) {
  const parent = school.parents[0];
  const asParent = await world.as.parent(parent);
  const scholarId = parent.children[0].id;
  const rows = await asParent.query(api.portfolio.listForGuardian, { scholarId });
  const tiles = await asParent.query(api.portfolio.coursesForGuardian, {
    scholarId,
  });
  return {
    subjectByTitle: Object.fromEntries(
      rows.map((row: { title: string; subject: string | null }) => [
        row.title,
        row.subject,
      ]),
    ),
    tiles: tiles.subjects.map((s: { name: string; workCount: number }) => [
      s.name,
      s.workCount,
    ]),
    otherWorkCount: tiles.otherWorkCount,
  };
}

async function oneSchoolWorld(t: T) {
  const world = await makeWorld(t, {
    schools: 2,
    scholarsPerSchool: 1,
    parentsPerSchool: 1,
  });
  await timetable(t, world.schools[0], ["Math", "Humanities", "Science"]);
  await timetable(t, world.schools[1], ["Robotics"]);
  return world;
}

describe("scanSubjectFrom", () => {
  const subjects = ["Humanities", "Math", "Science"];

  test("keeps a class name, in the class's own spelling", () => {
    expect(scanSubjectFrom("math", subjects)).toBe("Math");
    expect(scanSubjectFrom("Science", subjects)).toBe("Science");
  });

  test("files a near miss under the one class it fits", () => {
    expect(scanSubjectFrom("Mathematics", subjects)).toBe("Math");
    expect(scanSubjectFrom("Social Studies", subjects)).toBe("Humanities");
  });

  test("stores no subject for anything else", () => {
    expect(scanSubjectFrom(null, subjects)).toBe("");
    expect(scanSubjectFrom("Cooking", subjects)).toBe("");
    expect(scanSubjectFrom("general", subjects)).toBe("");
  });

  test("leaves the field unset at a school with no classes", () => {
    expect(scanSubjectFrom("Math", [])).toBeUndefined();
    expect(subjectListText([])).toBe("");
    expect(subjectListText(subjects)).toContain("- Math");
  });

  test("a stack's segments carry the model's subject through", () => {
    const [segment] = normalizeSegments(
      [{ startPage: 1, endPage: 2, subject: " Math " }],
      2,
    );
    expect(segment.subjectGuess).toBe("Math");
  });
});

describe("family portfolio subject groups", () => {
  test("a No assignment scan groups under its own subject", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    await seedScan(t, school, { title: "Fraction strips", subject: "Math" });
    await seedScan(t, school, { title: "Name survey", subject: "" });
    await seedScan(t, school, { title: "Old scan" });

    const view = await familyView(t, world, school);
    expect(view.subjectByTitle).toEqual({
      "Fraction strips": "Math",
      "Name survey": null,
      "Old scan": null,
    });
    expect(view.tiles).toEqual([["Math", 1]]);
    expect(view.otherWorkCount).toBe(2);
  });

  test("the assignment's subject wins over the scan's own", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const assignmentId = await t.run(async (ctx) => {
      const unitId = await ctx.db.insert("units", {
        teacherId: school.teacher.id,
        title: "Tide pools",
        isActive: true,
        subject: "Science",
        institutionId: school.id,
      });
      return await ctx.db.insert("assignments", {
        teacherId: school.teacher.id,
        unitId,
        scholarIds: [school.scholars[0].id],
        kind: "unit",
        startedAt: NOW - DAY,
      });
    });
    await seedScan(t, school, {
      title: "Tide pool map",
      subject: "Math",
      assignmentStatus: "confirmed",
      assignmentId,
    });

    const view = await familyView(t, world, school);
    expect(view.subjectByTitle).toEqual({ "Tide pool map": "Science" });
  });

  test("work filed to a unit with no subject stays under Other work", async () => {
    // Intake picks a subject for every scan, but the upload queue shows it
    // only on a scan with no assignment, so it must not place filed work.
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const assignmentId = await t.run(async (ctx) => {
      const unitId = await ctx.db.insert("units", {
        teacherId: school.teacher.id,
        title: "Free choice",
        isActive: true,
        institutionId: school.id,
      });
      return await ctx.db.insert("assignments", {
        teacherId: school.teacher.id,
        unitId,
        scholarIds: [school.scholars[0].id],
        kind: "unit",
        startedAt: NOW - DAY,
      });
    });
    await seedScan(t, school, {
      title: "Free choice page",
      subject: "Math",
      assignmentStatus: "confirmed",
      assignmentId,
    });

    const view = await familyView(t, world, school);
    expect(view.subjectByTitle).toEqual({ "Free choice page": null });
    expect(view.tiles).toEqual([]);
    expect(view.otherWorkCount).toBe(1);
  });
});

describe("setting a scan's subject in the upload queue", () => {
  test("offers the scan's own school's classes", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const itemId = await seedScan(t, school, { title: "Poem" });
    const asTeacher = await world.as.staffOf(school);

    expect(
      await asTeacher.query(api.portfolio.subjectOptionsForItem, {
        itemId,
        at: NOW,
      }),
    ).toEqual(["Humanities", "Math", "Science"]);

    // A platform admin reaches every school: the options still come from the
    // scan's school, never a default one.
    const roboticsScan = await seedScan(t, world.schools[1], { title: "Robot arm" });
    const asAdmin = await world.as.platformAdmin();
    expect(
      await asAdmin.query(api.portfolio.subjectOptionsForItem, {
        itemId: roboticsScan,
        at: NOW,
      }),
    ).toEqual(["Robotics"]);
  });

  test("setting a subject counts as staff taking over a recorded talk", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const itemId = await seedScan(t, school, { title: "Talk" });
    const takeId = await t.run(async (ctx) => {
      await ctx.db.patch(itemId, { source: "decibel_meter" });
      return await ctx.db.insert("decibelMeterTakes", {
        portfolioItemId: itemId,
        institutionId: school.id,
        recordedBy: school.scholars[0].id,
        durationMs: 60_000,
        levels: "",
        frameMs: 100,
        roomDbfs: -40,
        thresholdDb: 10,
      });
    });
    const asTeacher = await world.as.staffOf(school);
    await asTeacher.mutation(api.portfolio.setSubject, { itemId, subject: "Humanities" });
    expect((await t.run((ctx) => ctx.db.get(takeId)))?.staffTookOverAt).toBe(NOW);
  });

  test("staff set, map and clear a subject; a non-class is refused", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const itemId = await seedScan(t, school, { title: "Poem" });
    const asTeacher = await world.as.staffOf(school);
    const subject = async () =>
      (await t.run((ctx) => ctx.db.get(itemId)))?.subject;

    await asTeacher.mutation(api.portfolio.setSubject, {
      itemId,
      subject: "Humanities",
    });
    expect(await subject()).toBe("Humanities");

    await asTeacher.mutation(api.portfolio.setSubject, {
      itemId,
      subject: "mathematics",
    });
    expect(await subject()).toBe("Math");

    await expect(
      asTeacher.mutation(api.portfolio.setSubject, {
        itemId,
        subject: "Robotics",
      }),
    ).rejects.toThrow(/isn't one of the school's subjects/);
    expect(await subject()).toBe("Math");

    await asTeacher.mutation(api.portfolio.setSubject, { itemId, subject: null });
    expect(await subject()).toBe("");
  });

  test("another school's staff and a parent can't read or set it", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const [school, otherSchool] = world.schools;
    const itemId = await seedScan(t, school, { title: "Poem" });
    const asOtherTeacher = await world.as.staffOf(otherSchool);
    const asParent = await world.as.parent(school.parents[0]);

    await expect(
      asOtherTeacher.mutation(api.portfolio.setSubject, {
        itemId,
        subject: "Math",
      }),
    ).rejects.toThrow();
    await expect(
      asOtherTeacher.query(api.portfolio.subjectOptionsForItem, {
        itemId,
        at: NOW,
      }),
    ).rejects.toThrow();
    await expect(
      asParent.mutation(api.portfolio.setSubject, { itemId, subject: "Math" }),
    ).rejects.toThrow(/Forbidden/);
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.subject).toBeUndefined();
  });
});

describe("intake", () => {
  const reply = (text: string) => ({
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage: { input_tokens: 5, output_tokens: 7 },
  });
  const storedSubjects = (t: T, schoolId: Id<"institutions">) =>
    t.run(async (ctx) =>
      (await ctx.db.query("portfolioItems").collect())
        .filter((item) => item.institutionId === schoolId)
        .map((item) => item.subject),
    );

  test("a photo's subject is mapped to the school's class", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    // A 1x1 PNG: the intake sniffs the real type from its bytes.
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      ),
      (c) => c.charCodeAt(0),
    );
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob([png], { type: "image/png" })),
    );
    modelReply.mockImplementationOnce(async () =>
      reply('{"detectedName":null,"caption":"Fractions","subject":"Mathematics"}'),
    );

    const result = await t.action(internal.portfolioActions.ingestScan, {
      source: "upload",
      originalStorageId: storageId,
      fileMimeType: "image/png",
      title: "Photo.png",
      institutionId: school.id,
    });
    expect(result.created).toBe(1);
    expect(await storedSubjects(t, school.id)).toEqual(["Math"]);
  });

  test("each PDF segment's subject is mapped; one that fits nothing is stored as none", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.addPage();
    // A fresh copy: Blob takes ArrayBuffer-backed bytes, which save() doesn't promise.
    const bytes = new Uint8Array(await pdf.save());
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob([bytes], { type: "application/pdf" })),
    );
    modelReply.mockImplementationOnce(async () =>
      reply(
        JSON.stringify({
          segments: [
            { startPage: 1, endPage: 1, caption: "Fractions", subject: "Mathematics" },
            { startPage: 2, endPage: 2, caption: "Name survey", subject: null },
          ],
        }),
      ),
    );

    const result = await t.action(internal.portfolioActions.ingestScan, {
      source: "upload",
      originalStorageId: storageId,
      fileMimeType: "application/pdf",
      title: "Stack.pdf",
      institutionId: school.id,
    });
    expect(result.created).toBe(2);
    expect((await storedSubjects(t, school.id)).sort()).toEqual(["", "Math"]);
  });
});

describe("subject backfill", () => {
  test("picks only unfiled pages nobody has read for a subject", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const unread = await seedScan(t, school, {
      title: "Unread",
      institutionId: null,
    });
    await seedScan(t, school, { title: "Read, none fits", subject: "" });
    await seedScan(t, school, { title: "Read", subject: "Math" });
    // Files intake can't read either: a model call on them would only fail.
    await seedScan(t, school, { title: "Talk", fileMimeType: "audio/webm" });
    await seedScan(t, school, { title: "Drawing", fileMimeType: "image/svg+xml" });
    // Work filed to an assignment shows under the unit's subject already.
    const assignmentId = await t.run(async (ctx) => {
      const unitId = await ctx.db.insert("units", {
        teacherId: school.teacher.id,
        title: "Tide pools",
        isActive: true,
        institutionId: school.id,
      });
      return await ctx.db.insert("assignments", {
        teacherId: school.teacher.id,
        unitId,
        scholarIds: [school.scholars[0].id],
        kind: "unit",
        startedAt: NOW - DAY,
      });
    });
    await seedScan(t, school, {
      title: "Tide pool map",
      assignmentStatus: "confirmed",
      assignmentId,
    });

    const page = await t.run((ctx) =>
      ctx.runQuery(internal.portfolio.subjectBackfillCandidates, {
        at: NOW,
        cursor: null,
        numItems: 50,
      }),
    );
    // The unstamped scan takes its school, and its school's classes, from
    // its scholar.
    expect(
      page.candidates.map((c) => [c._id, c.institutionId, c.subjects]),
    ).toEqual([[unread, school.id, ["Humanities", "Math", "Science"]]]);
    expect(page.noSubjects).toBe(0);
    expect(page.isDone).toBe(true);
  });

  test("a school with no classes is skipped and counted, then read once it has some", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, {
      schools: 1,
      scholarsPerSchool: 1,
      parentsPerSchool: 0,
      includePlatformAdmin: false,
    });
    const school = world.schools[0];
    const itemId = await seedScan(t, school, { title: "Fractions" });

    const before = await t.action(internal.portfolioActions.backfillScanSubjects, {});
    expect(before).toEqual({ considered: 0, skippedNoSubjects: 1, more: false, picks: [] });
    expect(modelReply).not.toHaveBeenCalled();
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.subject).toBeUndefined();

    await timetable(t, school, ["Math"]);
    await t.action(internal.portfolioActions.backfillScanSubjects, {});
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.subject).toBe("Math");
  });

  test("a failed read is listed, and stored as no subject only on a real run", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const itemId = await seedScan(t, world.schools[0], { title: "Lost file" });
    await t.run(async (ctx) => {
      const item = await ctx.db.get(itemId);
      await ctx.storage.delete(item!.fileStorageId!);
    });

    const dry = await t.action(internal.portfolioActions.backfillScanSubjects, {
      dryRun: true,
    });
    expect(dry.picks).toEqual([
      { itemId, title: "Lost file", error: "Storage blob missing" },
    ]);
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.subject).toBeUndefined();

    await t.action(internal.portfolioActions.backfillScanSubjects, {});
    // Stored as "" so the next run moves on; staff can still set it by hand.
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.subject).toBe("");
    const next = await t.action(internal.portfolioActions.backfillScanSubjects, {});
    expect(next.considered).toBe(0);
  });

  test("a run stops at its limit and says there is more", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    await seedScan(t, world.schools[0], { title: "First" });
    await seedScan(t, world.schools[0], { title: "Second" });

    const first = await t.action(internal.portfolioActions.backfillScanSubjects, {
      limit: 1,
    });
    expect([first.considered, first.more]).toEqual([1, true]);
    const second = await t.action(internal.portfolioActions.backfillScanSubjects, {
      limit: 1,
    });
    expect([second.considered, second.more]).toEqual([1, false]);
    expect(modelReply).toHaveBeenCalledTimes(2);
  });

  test("a dry run writes nothing; a real run maps the pick to a class", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const itemId = await seedScan(t, world.schools[0], { title: "Fractions" });

    const dry = await t.action(internal.portfolioActions.backfillScanSubjects, {
      dryRun: true,
    });
    expect(dry.picks).toEqual([
      { itemId, title: "Fractions", subject: "Math" },
    ]);
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.subject).toBeUndefined();

    await t.action(internal.portfolioActions.backfillScanSubjects, {});
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.subject).toBe("Math");
    expect(modelReply).toHaveBeenCalledTimes(2);
  });

  test("a read never overwrites a subject staff set meanwhile", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const itemId = await seedScan(t, world.schools[0], {
      title: "Poem",
      subject: "Humanities",
    });
    await t.run((ctx) =>
      ctx.runMutation(internal.portfolio.aiPatchSubject, {
        itemId,
        subject: "Math",
      }),
    );
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.subject).toBe(
      "Humanities",
    );
  });
});
