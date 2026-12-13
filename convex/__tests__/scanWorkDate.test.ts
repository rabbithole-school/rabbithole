import { convexTest, type TestConvex } from "convex-test";
import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  normalizeWrittenDate,
  portfolioWorkTime,
  resolveWorkDate,
  writtenDateDayKey,
} from "../lib/scanWorkDate";
import { normalizeSegments } from "../lib/pdfSegments";
import { reconcilePortfolioMaterialization } from "../portfolioMaterialize";
import {
  makeActivity,
  makeLesson,
  makeUnit,
  makeWorld,
  type WorldSchool,
} from "./factories/world";
import "../portfolioActions";

// The day a scan's work was done (portfolioItems.workDate): copied from the
// date written on the page at intake, set or cleared ("Now") in the upload
// queue, and read wherever scanned work is placed in time.

const modelReply = vi.hoisted(() =>
  vi.fn(async () => ({
    content: [{ type: "text", text: "{}" }],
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

// Thursday morning, Dec 3 2026, in Honolulu (the default school time zone).
const NOW = Date.parse("2026-12-03T09:00:00-10:00");
const HONOLULU = "Pacific/Honolulu";
const SEPT_17_NOON = Date.parse("2026-09-17T12:00:00-10:00");
const OCT_1_NOON = Date.parse("2026-10-01T12:00:00-10:00");
const NOV_10 = Date.parse("2026-11-10T10:00:00-10:00");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  modelReply.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type T = TestConvex<typeof schema>;

describe("reading the written date", () => {
  test("sanitizes the model's field", () => {
    expect(normalizeWrittenDate({ year: null, month: 9, day: 17 })).toEqual({
      year: null,
      month: 9,
      day: 17,
    });
    expect(normalizeWrittenDate({ year: 26, month: "9", day: "17" })).toEqual({
      year: 2026,
      month: 9,
      day: 17,
    });
    expect(normalizeWrittenDate({ month: 13, day: 1 })).toBeNull();
    expect(normalizeWrittenDate({ month: 2, day: 0 })).toBeNull();
    expect(normalizeWrittenDate({ year: 202, month: 2, day: 3 })).toBeNull();
    expect(normalizeWrittenDate("9-17")).toBeNull();
    expect(normalizeWrittenDate(null)).toBeNull();
  });

  test("a date with no year is the latest before arrival, unless just ahead", () => {
    expect(writtenDateDayKey({ year: null, month: 9, day: 17 }, "2026-12-03")).toBe(
      "2026-09-17",
    );
    // December work scanned in January is last year's.
    expect(writtenDateDayKey({ year: null, month: 12, day: 18 }, "2027-01-05")).toBe(
      "2026-12-18",
    );
    // A sheet dated ahead stays Now rather than landing a year back.
    expect(writtenDateDayKey({ year: null, month: 12, day: 4 }, "2026-12-03")).toBeNull();
    expect(writtenDateDayKey({ year: null, month: 1, day: 5 }, "2026-12-20")).toBeNull();
    // Fall work scanned at the end of the year keeps its date.
    expect(writtenDateDayKey({ year: null, month: 9, day: 17 }, "2027-05-20")).toBe(
      "2026-09-17",
    );
    expect(writtenDateDayKey({ year: null, month: 6, day: 1 }, "2026-12-03")).toBe(
      "2026-06-01",
    );
    // Feb 29 finds the leap year.
    expect(writtenDateDayKey({ year: null, month: 2, day: 29 }, "2029-01-10")).toBe(
      "2028-02-29",
    );
  });

  test("keeps Now for the arrival day, a future day, an old day or no such day", () => {
    const received = "2026-12-03";
    expect(writtenDateDayKey({ year: null, month: 12, day: 3 }, received)).toBeNull();
    expect(writtenDateDayKey({ year: 2026, month: 12, day: 9 }, received)).toBeNull();
    expect(writtenDateDayKey({ year: 2024, month: 9, day: 17 }, received)).toBeNull();
    expect(writtenDateDayKey({ year: 2026, month: 2, day: 30 }, received)).toBeNull();
    expect(writtenDateDayKey(null, received)).toBeNull();
  });

  test("stores noon, school time, on that day", () => {
    expect(resolveWorkDate({ year: null, month: 9, day: 17 }, NOW, HONOLULU)).toBe(
      SEPT_17_NOON,
    );
    expect(resolveWorkDate({ year: null, month: 12, day: 3 }, NOW, HONOLULU)).toBeUndefined();
  });

  test("a stack's segments carry the date through", () => {
    const [first, second] = normalizeSegments(
      [
        { startPage: 1, endPage: 1, writtenDate: { year: null, month: 9, day: 17 } },
        { startPage: 2, endPage: 2, writtenDate: "yesterday" },
      ],
      2,
    );
    expect(first.writtenDate).toEqual({ year: null, month: 9, day: 17 });
    expect(second.writtenDate).toBeNull();
  });

  test("an undated item is placed by its arrival", () => {
    expect(portfolioWorkTime({ _creationTime: NOW })).toBe(NOW);
    expect(portfolioWorkTime({ _creationTime: NOW, workDate: SEPT_17_NOON })).toBe(
      SEPT_17_NOON,
    );
  });
});

async function oneSchoolWorld(t: T) {
  return await makeWorld(t, {
    schools: 2,
    scholarsPerSchool: 1,
    parentsPerSchool: 1,
  });
}

/** A filed, family-shared PDF scan for the school's first scholar. */
async function seedScan(t: T, school: WorldSchool, title: string) {
  const scholarId = school.scholars[0].id;
  return await t.run(async (ctx) => {
    const fileStorageId = await ctx.storage.store(
      new Blob(["%PDF-1.4"], { type: "application/pdf" }),
    );
    const itemId = await ctx.db.insert("portfolioItems", {
      scholarId,
      title,
      source: "google_drive",
      fileMimeType: "application/pdf",
      fileStorageId,
      matchStatus: "confirmed",
      processingStatus: "ready",
      assignmentStatus: "none",
      familyVisibility: "attributed_families",
      institutionId: school.id,
    });
    await ctx.db.insert("portfolioAttributions", {
      portfolioItemId: itemId,
      scholarId,
      attributedAt: Date.now(),
    });
    return itemId;
  });
}

/** File the scan to an offline activity, as the queue's activity picker does. */
async function fileToActivity(t: T, school: WorldSchool, itemId: Id<"portfolioItems">) {
  const unitId = await makeUnit(t, school.teacher, school);
  const lessonId = await makeLesson(t, unitId);
  const activityId = await makeActivity(t, lessonId, { kind: "offline", title: "Number bonds" });
  return await t.run(async (ctx) => {
    await ctx.db.patch(itemId, { activityId });
    await reconcilePortfolioMaterialization(ctx, itemId);
    const [deliverable] = await ctx.db
      .query("deliverables")
      .withIndex("by_portfolioItem", (q) => q.eq("portfolioItemId", itemId))
      .collect();
    return { activityId, deliverable };
  });
}

/** When the filed scan's completion and session notes are dated. */
async function filedTimes(t: T, itemId: Id<"portfolioItems">) {
  return await t.run(async (ctx) => {
    const [deliverable] = await ctx.db
      .query("deliverables")
      .withIndex("by_portfolioItem", (q) => q.eq("portfolioItemId", itemId))
      .collect();
    const completions = (await ctx.db.query("activityCompletions").collect()).filter(
      (c) => c.sessionId === deliverable.sessionId,
    );
    const notes = await ctx.db
      .query("masteryObservations")
      .withIndex("by_session", (q) => q.eq("sessionId", deliverable.sessionId))
      .collect();
    return {
      completedAt: completions.map((c) => c.completedAt),
      rubricNotes: notes.map((n) => n.observedAt),
    };
  });
}

/** A current session note on the same concept as `skill`, from November. */
async function seedNovemberNote(t: T, scholarId: Id<"users">) {
  return await t.run((ctx) =>
    ctx.db.insert("masteryObservations", {
      scholarId,
      conceptLabel: "Subtraction within 20",
      domain: "Math",
      observedAt: NOV_10,
      transcriptExcerpt: "fixture",
      masteryLevel: 4,
      confidenceScore: 0.9,
      evidenceSummary: "Solved them all in the session",
      evidenceType: "direct_demonstration",
      attemptContext: "tutor session",
      studentInitiated: false,
      isSuperseded: false,
    }),
  );
}

const skill = {
  conceptLabel: "Subtraction within 20",
  domain: "Math",
  masteryLevel: 2,
  confidenceScore: 0.8,
  evidenceType: "direct_demonstration",
  evidenceSummary: "Subtracted with a number line",
  transcriptExcerpt: "13 − 5 = 8",
};

const slip = {
  conceptLabel: "Subtraction within 20",
  domain: "Math",
  masteryLevel: 1,
  confidenceScore: 0.9,
  evidenceType: "misconception_signal",
  evidenceSummary: "Wrote 14 − 6 = 12",
  transcriptExcerpt: "14 − 6 = 12",
};

async function scanNotesObservedAt(t: T, itemId: Id<"portfolioItems">) {
  return await t.run(async (ctx) =>
    (
      await ctx.db
        .query("masteryObservations")
        .withIndex("by_portfolioItem", (q) => q.eq("portfolioItemId", itemId))
        .collect()
    ).map((note) => note.observedAt),
  );
}

describe("intake", () => {
  test("each segment of a stack is dated by what its page says", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.addPage();
    const bytes = new Uint8Array(await pdf.save());
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob([bytes], { type: "application/pdf" })),
    );
    modelReply.mockImplementationOnce(async () => ({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            segments: [
              {
                startPage: 1,
                endPage: 1,
                caption: "Subtraction",
                writtenDate: { year: null, month: 9, day: 17 },
              },
              { startPage: 2, endPage: 2, caption: "Drawing", writtenDate: null },
            ],
          }),
        },
      ],
      stop_reason: "end_turn",
      usage: { input_tokens: 5, output_tokens: 7 },
    }));

    const result = await t.action(internal.portfolioActions.ingestScan, {
      source: "upload",
      originalStorageId: storageId,
      fileMimeType: "application/pdf",
      title: "Stack.pdf",
      institutionId: school.id,
    });
    expect(result.created).toBe(2);
    const stored = await t.run(async (ctx) =>
      (await ctx.db.query("portfolioItems").collect())
        .filter((item) => item.institutionId === school.id)
        .map((item) => [item.pageRange?.start ?? 0, item.workDate ?? null]),
    );
    expect(stored.sort()).toEqual([
      [1, SEPT_17_NOON],
      [2, null],
    ]);
  });
});

describe("upload queue date", () => {
  test("staff date a scan, and its notes and family entry move with it", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const itemId = await seedScan(t, school, "Subtraction sheet");
    await t.mutation(internal.portfolioAssess.applyScanAssessment, {
      itemId,
      evidenceKind: "demonstrated_work",
      observations: [slip],
      learnerStatements: [],
    });
    expect(await scanNotesObservedAt(t, itemId)).toEqual([NOW]);

    const asTeacher = await world.as.staffOf(school);
    await asTeacher.mutation(api.portfolio.setWorkDate, { itemId, day: "2026-09-17" });
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.workDate).toBe(SEPT_17_NOON);
    expect(await scanNotesObservedAt(t, itemId)).toEqual([SEPT_17_NOON]);

    const asParent = await world.as.parent(school.parents[0]);
    const [entry] = await asParent.query(api.portfolio.listForGuardian, {
      scholarId: school.scholars[0].id,
    });
    expect(entry._creationTime).toBe(SEPT_17_NOON);

    // Now dates it by its arrival again.
    await asTeacher.mutation(api.portfolio.setWorkDate, { itemId, day: null });
    const item = await t.run((ctx) => ctx.db.get(itemId));
    expect(item?.workDate).toBeUndefined();
    expect(await scanNotesObservedAt(t, itemId)).toEqual([item!._creationTime]);
  });

  test("a scan read again keeps notes on the day its page says", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const itemId = await seedScan(t, school, "Subtraction sheet");
    await t.run((ctx) => ctx.db.patch(itemId, { workDate: SEPT_17_NOON }));
    await t.mutation(internal.portfolioAssess.applyScanAssessment, {
      itemId,
      evidenceKind: "demonstrated_work",
      observations: [slip],
      learnerStatements: [],
    });
    expect(await scanNotesObservedAt(t, itemId)).toEqual([SEPT_17_NOON]);
  });

  test("a scan filed to an activity marks it done on the page's day", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const itemId = await seedScan(t, school, "Number bonds sheet");
    await t.run((ctx) => ctx.db.patch(itemId, { workDate: SEPT_17_NOON }));
    await fileToActivity(t, school, itemId);
    expect(await filedTimes(t, itemId)).toEqual({
      completedAt: [SEPT_17_NOON],
      rubricNotes: [],
    });
  });

  test("dating a filed scan moves its completion and rubric note", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const itemId = await seedScan(t, school, "Number bonds sheet");
    const { deliverable } = await fileToActivity(t, school, itemId);
    await t.mutation(internal.deliverables.applyCheckResult, {
      deliverableId: deliverable._id,
      assessedSubmittedAt: deliverable.submittedAt,
      verdicts: [],
      overall: "full",
      feedback: "Made every bond to ten",
      conceptLabel: "Number bonds to 10",
      domain: "Math",
      masteryLevel: 3,
      confidence: 0.8,
    });
    // Undated, the scan's work is placed when it arrived.
    const arrival = (await t.run((ctx) => ctx.db.get(itemId)))!._creationTime;
    expect(await filedTimes(t, itemId)).toEqual({
      completedAt: [arrival],
      rubricNotes: [arrival],
    });

    const asTeacher = await world.as.staffOf(school);
    await asTeacher.mutation(api.portfolio.setWorkDate, { itemId, day: "2026-09-17" });
    expect(await filedTimes(t, itemId)).toEqual({
      completedAt: [SEPT_17_NOON],
      rubricNotes: [SEPT_17_NOON],
    });
  });

  test("a back-dated note doesn't replace a newer one on the same concept", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const novemberId = await seedNovemberNote(t, school.scholars[0].id);
    const itemId = await seedScan(t, school, "Subtraction sheet");
    await t.run((ctx) => ctx.db.patch(itemId, { workDate: SEPT_17_NOON }));
    await t.mutation(internal.portfolioAssess.applyScanAssessment, {
      itemId,
      evidenceKind: "demonstrated_work",
      observations: [skill],
      learnerStatements: [],
    });
    const current = await t.run(async (ctx) =>
      (await ctx.db.query("masteryObservations").collect())
        .filter((note) => !note.isSuperseded)
        .map((note) => note._id),
    );
    expect(current).toEqual([novemberId]);
  });

  test("re-dating a scan note before a newer one hands that one back", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const novemberId = await seedNovemberNote(t, school.scholars[0].id);
    const itemId = await seedScan(t, school, "Subtraction sheet");
    await t.mutation(internal.portfolioAssess.applyScanAssessment, {
      itemId,
      evidenceKind: "demonstrated_work",
      observations: [skill],
      learnerStatements: [],
    });
    const current = async () =>
      await t.run(async (ctx) =>
        (await ctx.db.query("masteryObservations").collect())
          .filter((note) => !note.isSuperseded)
          .map((note) => (note._id === novemberId ? "november" : "scan")),
      );
    // Dated by arrival (Dec 3), the scan note is the newest.
    expect(await current()).toEqual(["scan"]);

    const asTeacher = await world.as.staffOf(school);
    await asTeacher.mutation(api.portfolio.setWorkDate, { itemId, day: "2026-09-17" });
    expect(await current()).toEqual(["november"]);
    await asTeacher.mutation(api.portfolio.setWorkDate, { itemId, day: null });
    expect(await current()).toEqual(["scan"]);
  });

  test("a re-check of an older scanned sheet replaces its check-time note", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const itemId = await seedScan(t, school, "Number bonds sheet");
    const { deliverable } = await fileToActivity(t, school, itemId);
    // Before work dates, a rubric note was stamped when the check ran.
    const legacyId = await t.run((ctx) =>
      ctx.db.insert("masteryObservations", {
        scholarId: school.scholars[0].id,
        conceptLabel: "Number bonds to 10",
        domain: "Math",
        sessionId: deliverable.sessionId,
        observedAt: NOW + 5 * 60_000,
        transcriptExcerpt: "fixture",
        masteryLevel: 2,
        confidenceScore: 0.8,
        evidenceSummary: "Earlier check",
        evidenceType: "rubricCheck",
        attemptContext: "deliverable submission",
        studentInitiated: true,
        isSuperseded: false,
      }),
    );
    await t.mutation(internal.deliverables.applyCheckResult, {
      deliverableId: deliverable._id,
      assessedSubmittedAt: deliverable.submittedAt,
      verdicts: [],
      overall: "full",
      feedback: "Made every bond to ten",
      conceptLabel: "Number bonds to 10",
      domain: "Math",
      masteryLevel: 3,
      confidence: 0.8,
    });
    const current = await t.run(async (ctx) =>
      (await ctx.db.query("masteryObservations").collect())
        .filter((note) => !note.isSuperseded)
        .map((note) => (note._id === legacyId ? "earlier check" : note.evidenceSummary)),
    );
    expect(current).toEqual(["Made every bond to ten"]);
  });

  test("an observer revision quoting an earlier turn still replaces its note", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const scholarId = world.schools[0].scholars[0].id;
    const note = {
      scholarId,
      conceptLabel: "Subtraction within 20",
      domain: "Math",
      transcriptExcerpt: "fixture",
      masteryLevel: 2,
      confidenceScore: 0.8,
      evidenceType: "direct_demonstration",
      attemptContext: "tutor session",
      studentInitiated: false,
    };
    await t.mutation(internal.masteryObservations.record, {
      ...note,
      evidenceSummary: "First read",
      observedAt: NOW,
    });
    await t.mutation(internal.masteryObservations.record, {
      ...note,
      evidenceSummary: "Revised read",
      observedAt: NOW - 10 * 60_000,
    });
    const current = await t.run(async (ctx) =>
      (await ctx.db.query("masteryObservations").collect())
        .filter((row) => !row.isSuperseded)
        .map((row) => row.evidenceSummary),
    );
    expect(current).toEqual(["Revised read"]);
  });

  test("a teacher's fluency reading keeps its own time", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const itemId = await seedScan(t, school, "Subtraction sheet");
    await t.mutation(internal.portfolioAssess.applyScanAssessment, {
      itemId,
      evidenceKind: "demonstrated_work",
      observations: [slip],
      learnerStatements: [],
    });
    const teacherReadAt = NOW + 60_000;
    await t.run(async (ctx) => {
      const [note] = await ctx.db
        .query("masteryObservations")
        .withIndex("by_portfolioItem", (q) => q.eq("portfolioItemId", itemId))
        .collect();
      await ctx.db.patch(note._id, {
        fluencyLevel: 3,
        fluencySource: "teacher",
        fluencyObservedAt: teacherReadAt,
      });
    });
    await (await world.as.staffOf(school)).mutation(api.portfolio.setWorkDate, {
      itemId,
      day: "2026-09-17",
    });
    const [note] = await t.run((ctx) =>
      ctx.db
        .query("masteryObservations")
        .withIndex("by_portfolioItem", (q) => q.eq("portfolioItemId", itemId))
        .collect(),
    );
    expect([note.observedAt, note.fluencyObservedAt]).toEqual([SEPT_17_NOON, teacherReadAt]);
  });

  test("the page's date doesn't replace one staff already set", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const itemId = await seedScan(t, school, "Subtraction sheet");
    const asTeacher = await world.as.staffOf(school);
    await asTeacher.mutation(api.portfolio.setWorkDate, { itemId, day: "2026-10-01" });
    await t.mutation(internal.portfolio.aiPatchExtraction, {
      itemId,
      caption: "Subtraction practice",
      writtenDate: { year: null, month: 9, day: 17 },
    });
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.workDate).toBe(OCT_1_NOON);
  });

  test("a filed scan read after tagging moves to the page's day", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const school = world.schools[0];
    const itemId = await seedScan(t, school, "Number bonds sheet");
    await fileToActivity(t, school, itemId);
    await t.mutation(internal.portfolio.aiPatchExtraction, {
      itemId,
      writtenDate: { year: null, month: 9, day: 17 },
    });
    expect(await filedTimes(t, itemId)).toEqual({
      completedAt: [SEPT_17_NOON],
      rubricNotes: [],
    });
  });

  test("refuses a future day, a non-date, a day over a year old, another school and a parent", async () => {
    const t = convexTest(schema, modules);
    const world = await oneSchoolWorld(t);
    const [school, otherSchool] = world.schools;
    const itemId = await seedScan(t, school, "Subtraction sheet");
    const asTeacher = await world.as.staffOf(school);

    await expect(
      asTeacher.mutation(api.portfolio.setWorkDate, { itemId, day: "2026-12-04" }),
    ).rejects.toThrow(/after today/);
    await expect(
      asTeacher.mutation(api.portfolio.setWorkDate, { itemId, day: "2026-02-30" }),
    ).rejects.toThrow(/isn't a date/);
    await expect(
      asTeacher.mutation(api.portfolio.setWorkDate, { itemId, day: "2025-12-01" }),
    ).rejects.toThrow(/more than a year/);
    await expect(
      (await world.as.staffOf(otherSchool)).mutation(api.portfolio.setWorkDate, {
        itemId,
        day: "2026-09-17",
      }),
    ).rejects.toThrow();
    await expect(
      (await world.as.parent(school.parents[0])).mutation(api.portfolio.setWorkDate, {
        itemId,
        day: "2026-09-17",
      }),
    ).rejects.toThrow(/Forbidden/);
    expect((await t.run((ctx) => ctx.db.get(itemId)))?.workDate).toBeUndefined();
  });
});
