// The Pace lens on the Skills pages, end to end in convex-test: the math and
// science reads count only what a scholar LEARNED in the last school month
// (misses or a "not yet" note first), keep what they already knew out of the
// months, withhold a pace that rests on too little, and refuse another
// school's teacher. Every person is made up (the makeWorld cast).

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { FLUENT_REPS } from "../lib/practice/scheduler";
import { makeWorld } from "./factories/world";
import { atClock } from "./clockTestHelpers";
import type { ScoredPaceReading } from "../../shared/paceLens";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const _make = () => convexTest(schema, modules);
type T = ReturnType<typeof _make>;

const DAY = 86_400_000;
const WNA = "whole-number-arithmetic";

/** Two schools whose scholars joined a year ago, so the whole month counts. */
async function worldJoinedLastYear(t: T) {
  return await atClock(Date.now() - 365 * DAY, () =>
    makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false }),
  );
}

describe("math pace", () => {
  async function fluent(t: T, scholarId: Id<"users">, skillKey: string, at: number, misses: number) {
    await t.run(async (ctx) => {
      await ctx.db.insert("practiceMastery", {
        scholarId,
        skillKey,
        domain: WNA,
        repetition: FLUENT_REPS,
        halfLifeDays: 30,
        frontier: false,
        source: "practice",
        updatedAt: at,
        becameFluentAt: at,
        frontierAdvancedAt: at,
      });
      for (let i = 0; i < misses; i++) {
        await ctx.db.insert("practiceAttempts", {
          scholarId,
          nodeKey: skillKey,
          correct: false,
          createdAt: at - (i + 1) * DAY,
        });
      }
    });
  }

  test("months come only from skills learned in the last school month", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const [scholar, sparse] = world.schools[0].scholars;
    const now = Date.now();
    // Grade 1 holds twelve skills, so each is 10/12 of a month.
    await t.run(async (ctx) => {
      for (let i = 1; i <= 12; i++) {
        await ctx.db.insert("knowledgeNodes", { nodeKey: `g1-${i}`, label: `Skill ${i}`, domain: WNA, grade: "1" });
      }
    });
    // Four learned with misses on the way, five already known, all this week.
    for (let i = 1; i <= 4; i++) await fluent(t, scholar.id, `g1-${i}`, now - 2 * DAY, 2);
    for (let i = 5; i <= 9; i++) await fluent(t, scholar.id, `g1-${i}`, now - 2 * DAY, 0);
    // Learned two months ago: outside the window.
    await fluent(t, scholar.id, "g1-10", now - 60 * DAY, 2);
    // Too little to read: three skills.
    for (let i = 1; i <= 3; i++) await fluent(t, sparse.id, `g1-${i}`, now - 2 * DAY, 2);

    const mine = (await teacher.query(api.cohortPractice.paceForScholar, { scholarId: scholar.id }))!;
    expect(mine.overall).toEqual(expect.objectContaining({ learned: 4, known: 5, withheld: null }));
    expect(mine.overall!.learnedMonths).toBeCloseTo(4 * (10 / 12));
    expect(mine.overall!.pace).toBeCloseTo(mine.overall!.learnedMonths / mine.overall!.schoolMonths);
    // The last school month is 22 class days, a hair over one month of school.
    expect(mine.overall!.schoolMonths).toBeGreaterThanOrEqual(1);
    expect(mine.overall!.schoolMonths).toBeLessThan(1.05);
    const area = mine.domains.find((d) => d.domain === WNA)!;
    expect(area.pace.pace).toBeCloseTo(mine.overall!.pace!);

    const few = (await teacher.query(api.cohortPractice.paceForScholar, { scholarId: sparse.id }))!;
    expect(few.overall).toEqual(expect.objectContaining({ pace: null, withheld: "few_items", learned: 3 }));
  });

  test("another school's teacher is refused", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const foreign = await world.as.staffOf(world.schools[1]);
    await expect(
      foreign.query(api.cohortPractice.paceForScholar, { scholarId: world.schools[0].scholars[0].id }),
    ).rejects.toThrow();
  });
});

describe("science pace", () => {
  // Ten grade 3 life science expectations: each is one month of the band's ten.
  const CODES = Array.from({ length: 10 }, (_, i) => `3-LS1-${i + 1}`);

  async function seedNgss(t: T): Promise<Record<string, Id<"standards">>> {
    return await t.run(async (ctx) => {
      const documentId = await ctx.db.insert("standardsDocuments", {
        asnDocumentId: "D2454348",
        title: "Next Generation Science Standards",
        subject: "Science",
        jurisdiction: "NGSS",
      });
      const ids: Record<string, Id<"standards">> = {};
      for (const code of CODES) {
        ids[code] = await ctx.db.insert("standards", {
          asnId: `asn-${code}`,
          notation: code,
          description: `Expectation ${code}`,
          gradeLevels: ["3"],
          subject: "Science",
          statementLabel: "Performance Expectation",
          isLeaf: true,
          documentId,
        });
      }
      return ids;
    });
  }

  async function note(
    t: T,
    scholarId: Id<"users">,
    standardIds: Id<"standards">[] | undefined,
    over: { level: number; wrongIdea?: boolean; observedAt: number; superseded?: boolean; supersedesId?: Id<"masteryObservations"> },
  ) {
    return await t.run((ctx) =>
      ctx.db.insert("masteryObservations", {
        scholarId,
        conceptLabel: "A science idea",
        domain: "Biology",
        observedAt: over.observedAt,
        transcriptExcerpt: "(fixture)",
        masteryLevel: over.level,
        confidenceScore: 0.8,
        evidenceSummary: "Reasoned about it in their own words.",
        evidenceType: over.wrongIdea ? "misconception_signal" : "direct_demonstration",
        attemptContext: "tutor session",
        studentInitiated: false,
        isSuperseded: over.superseded ?? false,
        ...(over.supersedesId ? { supersedesId: over.supersedesId } : {}),
        ...(standardIds === undefined ? {} : { standardIds }),
      }),
    );
  }

  test("every idea first shown in the month counts, whether or not a \"not yet\" came first", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const [scholar, sparse] = world.schools[0].scholars;
    const ids = await seedNgss(t);
    const now = Date.now();

    // Three learned through separate notes: a wrong idea or a partway note,
    // then shown this week.
    for (const code of CODES.slice(0, 3)) {
      await note(t, scholar.id, [ids[code]], { level: 1, wrongIdea: code === CODES[0], observedAt: now - 9 * DAY });
      await note(t, scholar.id, [ids[code]], { level: 2, observedAt: now - 3 * DAY });
    }
    // Three learned through the observer's re-observation: the partway note
    // was replaced (and never tagged), so only the chain shows it.
    for (const code of CODES.slice(3, 6)) {
      const older = await note(t, scholar.id, undefined, { level: 1, observedAt: now - 8 * DAY, superseded: true });
      await note(t, scholar.id, [ids[code]], { level: 2.5, observedAt: now - 2 * DAY, supersedesId: older });
    }
    // Three already right the first time. With no science check-ins these
    // count too (shared/paceLens.ts, SCIENCE_PACE_CAVEAT).
    for (const code of CODES.slice(6, 9)) {
      await note(t, scholar.id, [ids[code]], { level: 2, observedAt: now - 4 * DAY });
    }
    // Shown long ago: not this month's.
    await note(t, scholar.id, [ids[CODES[9]]], { level: 1, observedAt: now - 200 * DAY });
    await note(t, scholar.id, [ids[CODES[9]]], { level: 2, observedAt: now - 120 * DAY });
    // Too little to read.
    await note(t, sparse.id, [ids[CODES[0]]], { level: 1, observedAt: now - 9 * DAY });
    await note(t, sparse.id, [ids[CODES[0]]], { level: 2, observedAt: now - 3 * DAY });

    const mine = (await teacher.query(api.scienceStandards.paceForScholar, { scholarId: scholar.id }))!;
    expect(mine.overall).toEqual(expect.objectContaining({ learned: 9, known: 0, withheld: null }));
    expect(mine.overall!.learnedMonths).toBeCloseTo(9);
    expect(mine.overall!.pace).toBeCloseTo(9 / mine.overall!.schoolMonths);
    const lifeScience = mine.strands.find((s) => s.strand === "LS")!;
    expect(lifeScience.pace.pace).toBeCloseTo(mine.overall!.pace!);
    // No physical science on record: below the floor, so no pace.
    expect(mine.strands.find((s) => s.strand === "PS")!.pace).toEqual(
      expect.objectContaining({ pace: null, withheld: "few_items" }),
    );

    const few = (await teacher.query(api.scienceStandards.paceForScholar, { scholarId: sparse.id }))!;
    expect(few.overall).toEqual(expect.objectContaining({ pace: null, withheld: "few_items", learned: 1 }));
  });

  test("a showing from before the window counts as the first, even behind a later \"not yet\"", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    const now = Date.now();
    for (const code of CODES.slice(0, 8)) {
      // Shown in the autumn; a later partway note replaced it; shown again
      // this week in a separate note. The first showing was the autumn one.
      const autumn = await note(t, scholar.id, [ids[code]], { level: 2, observedAt: now - 100 * DAY, superseded: true });
      await note(t, scholar.id, [ids[code]], { level: 1, observedAt: now - 60 * DAY, supersedesId: autumn });
      await note(t, scholar.id, [ids[code]], { level: 2, observedAt: now - 3 * DAY });
    }
    const result = (await teacher.query(api.scienceStandards.paceForScholar, { scholarId: scholar.id }))!;
    expect(result.overall).toEqual(expect.objectContaining({ learned: 0, known: 0, learnedMonths: 0 }));
  });

  test("an earlier showing merged away as a near-duplicate is still the first", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    const now = Date.now();
    for (const code of CODES.slice(0, 8)) {
      // The autumn note was replaced by a near-duplicate with no link back.
      await note(t, scholar.id, [ids[code]], { level: 2, observedAt: now - 100 * DAY, superseded: true });
      await note(t, scholar.id, [ids[code]], { level: 2, observedAt: now - 3 * DAY });
    }
    const result = (await teacher.query(api.scienceStandards.paceForScholar, { scholarId: scholar.id }))!;
    expect(result.overall).toEqual(expect.objectContaining({ learned: 0, known: 0 }));
  });

  test("an idea shown before the month in another subject is not new this month", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    const now = Date.now();
    for (const code of CODES.slice(0, 8)) {
      const old = await note(t, scholar.id, [ids[code]], { level: 2, observedAt: now - 100 * DAY });
      await t.run((ctx) => ctx.db.patch(old, { domain: "Earth science" }));
      await note(t, scholar.id, [ids[code]], { level: 2, observedAt: now - 3 * DAY });
    }
    const result = (await teacher.query(api.scienceStandards.paceForScholar, { scholarId: scholar.id }))!;
    expect(result.overall).toEqual(expect.objectContaining({ learned: 0, known: 0 }));
  });

  test("a replaced note about another expectation is not this one's history", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    const now = Date.now();
    for (const code of CODES.slice(0, 8)) {
      // A showing of a different expectation in the autumn, replaced by this
      // week's first showing of this one: this one is new this month.
      const other = await note(t, scholar.id, [ids[CODES[9]]], { level: 2, observedAt: now - 100 * DAY, superseded: true });
      await note(t, scholar.id, [ids[code]], { level: 2, observedAt: now - 3 * DAY, supersedesId: other });
    }
    const result = (await teacher.query(api.scienceStandards.paceForScholar, { scholarId: scholar.id }))!;
    expect(result.overall).toEqual(expect.objectContaining({ learned: 8, known: 0, withheld: null }));
  });

  test("a scholar's panel reads the term: what was learned since it began", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    const now = Date.now();
    await t.run((ctx) =>
      ctx.db.insert("reportingPeriods", {
        label: "Fall",
        startsAt: now - 90 * DAY,
        endsAt: now + 30 * DAY,
        status: "open",
        institutionId: world.schools[0].id,
      }),
    );
    // Eight learned across the term, two of them before the last month.
    for (const [i, code] of CODES.slice(0, 8).entries()) {
      const shownAt = now - (i < 2 ? 60 : 5) * DAY;
      await note(t, scholar.id, [ids[code]], { level: 1, observedAt: shownAt - 10 * DAY });
      await note(t, scholar.id, [ids[code]], { level: 2, observedAt: shownAt });
    }
    // Shown before the term began: not this term's.
    await note(t, scholar.id, [ids[CODES[8]]], { level: 1, observedAt: now - 150 * DAY });
    await note(t, scholar.id, [ids[CODES[8]]], { level: 2, observedAt: now - 120 * DAY });

    const panel = await teacher.query(api.scienceStandards.forScholarStrand, { scholarId: scholar.id, strand: "LS" });
    expect(panel.termPace?.periodLabel).toBe("Fall");
    expect(panel.termPace?.pace).toEqual(expect.objectContaining({ learned: 8, known: 0, withheld: null }));
    expect(panel.termPace!.pace.learnedMonths).toBeCloseTo(8);
    // About three months of school: the pace is per month of school.
    expect(panel.termPace!.pace.schoolMonths).toBeGreaterThan(2.5);
    expect(panel.termPace!.pace.pace).toBeCloseTo(8 / panel.termPace!.pace.schoolMonths);
  });

  test("another school's teacher is refused", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const foreign = await world.as.staffOf(world.schools[1]);
    await expect(
      foreign.query(api.scienceStandards.paceForScholar, { scholarId: world.schools[0].scholars[0].id }),
    ).rejects.toThrow();
  });
});

describe("scored pace (Reading & writing, the Science categories)", () => {
  async function score(
    t: T,
    scholarId: Id<"users">,
    competency: string,
    at: number,
    runs: number[],
    opts: { current?: boolean; rubricHash?: string; framework?: string; noData?: boolean } = {},
  ) {
    const sorted = [...runs].sort((a, b) => a - b);
    await t.run(async (ctx) => {
      await ctx.db.insert("competencyScores", {
        scholarId,
        framework: opts.framework ?? "humanities",
        competency,
        status: opts.noData ? "no_data" : "level",
        ...(opts.noData ? {} : { level: sorted[Math.floor(sorted.length / 2)], runs }),
        strengths: [],
        weaknesses: [],
        notElicited: [],
        pieces: [],
        pieceCount: 0,
        rubricHash: opts.rubricHash ?? "rubric-a",
        evidenceHash: `pass-${at}`,
        model: "test-model",
        frameworkVersion: 5,
        scoredAt: at,
        isSuperseded: !(opts.current ?? false),
      });
    });
  }

  type Readings = Array<{ competency: string; reading: ScoredPaceReading }>;
  const byKey = (rows: Readings) => new Map(rows.map((r) => [r.competency, r.reading]));

  test("a part compares its current scoring with the latest same-rubric one five school months back", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const now = Date.now();
    await score(t, scholar.id, "ideas", now - 200 * DAY, [3.5, 4, 4]);
    await score(t, scholar.id, "ideas", now - 170 * DAY, [4.5, 4.5, 4.5]);
    // A month ago: too close to compare.
    await score(t, scholar.id, "ideas", now - 30 * DAY, [5, 5, 5]);
    // The current level is the median, 5.5; pace reads the run mean, 5⅔.
    await score(t, scholar.id, "ideas", now, [5.5, 5.5, 6], { current: true });
    // A later scoring that read lower: 0×, with the drop kept in the months.
    await score(t, scholar.id, "voice", now - 170 * DAY, [5, 5, 5]);
    await score(t, scholar.id, "voice", now, [4.5, 4.5, 5], { current: true });

    const readings = byKey((await teacher.query(api.competencyScores.paceForScholar, {
      scholarId: scholar.id,
      framework: "humanities",
    })) as Readings);
    const ideas = readings.get("ideas")!;
    expect(ideas.withheld).toBeNull();
    expect(ideas.fromAt).toBe(now - 170 * DAY);
    expect(ideas.toAt).toBe(now);
    expect(ideas.learnedMonths).toBeCloseTo((17 / 3 - 4.5) * 10);
    expect(ideas.schoolMonths).toBeGreaterThan(5);
    expect(ideas.schoolMonths).toBeLessThan(6);
    expect(ideas.pace).toBeCloseTo(ideas.learnedMonths / ideas.schoolMonths);

    const voice = readings.get("voice")!;
    expect(voice.pace).toBe(0);
    expect(voice.learnedMonths).toBeCloseTo((14 / 3 - 5) * 10);
    // Parts with no scoring have no reading (their cells show no data), and
    // the Writing roll-up needs four parts with a pace.
    expect(readings.has("organization")).toBe(false);
    expect(readings.get("writing")).toEqual(expect.objectContaining({ withheld: "few_parts", parts: { have: 2, need: 4 } }));
  });

  test("a scoring made with another rubric is never compared", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const now = Date.now();
    await score(t, scholar.id, "sci_inquiry", now - 200 * DAY, [3, 3, 3], { framework: "science", rubricHash: "old" });
    await score(t, scholar.id, "sci_inquiry", now - 20 * DAY, [4, 4, 4], { framework: "science", rubricHash: "new" });
    await score(t, scholar.id, "sci_inquiry", now, [4.5, 4.5, 4.5], { framework: "science", rubricHash: "new", current: true });

    const readings = byKey((await teacher.query(api.competencyScores.paceForScholar, {
      scholarId: scholar.id,
      framework: "science",
    })) as Readings);
    expect(readings.get("sci_inquiry")).toEqual(
      expect.objectContaining({ pace: null, withheld: "no_history", earliestAt: now - 20 * DAY }),
    );
  });

  test("Writing averages its parts' own rates once four have a pace", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const now = Date.now();
    const parts: Array<[string, number, number]> = [
      ["ideas", 4, 5],
      ["organization", 4, 4.5],
      ["voice", 5, 4.5],
      ["word_choice", 4, 6],
    ];
    for (const [key, then, later] of parts) {
      await score(t, scholar.id, key, now - 170 * DAY, [then, then, then]);
      await score(t, scholar.id, key, now, [later, later, later], { current: true });
    }
    const readings = byKey((await teacher.query(api.competencyScores.paceForScholar, {
      scholarId: scholar.id,
      framework: "humanities",
    })) as Readings);
    const months = readings.get("ideas")!.schoolMonths;
    // (+10 + 5 − 5 + 20) months of material ÷ 4 parts, before any floor at 0.
    expect(readings.get("writing")).toEqual(
      expect.objectContaining({ withheld: null, parts: { have: 4, need: 4 } }),
    );
    expect(readings.get("writing")!.pace).toBeCloseTo(7.5 / months);
  });

  test("a teacher's override counts at either end, on a no-data scoring too", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const now = Date.now();
    await score(t, scholar.id, "ideas", now - 170 * DAY, [4, 4, 4]);
    await score(t, scholar.id, "ideas", now, [4, 4, 4], { current: true });
    await t.run(async (ctx) => {
      const row = (await ctx.db
        .query("competencyScores")
        .withIndex("by_scholar_framework_current", (q) =>
          q.eq("scholarId", scholar.id).eq("framework", "humanities").eq("isSuperseded", false),
        )
        .first())!;
      await ctx.db.patch(row._id, {
        status: "no_data",
        level: undefined,
        runs: undefined,
        override: { level: 5, note: "", byUserId: scholar.id, at: now },
      });
    });
    const readings = byKey((await teacher.query(api.competencyScores.paceForScholar, {
      scholarId: scholar.id,
      framework: "humanities",
    })) as Readings);
    expect(readings.get("ideas")?.learnedMonths).toBeCloseTo(10);
  });

  test("the five school months are counted on the calendar, right at the edge", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    // 149 days apart, but 109 weekdays counting both ends: just over five
    // school months, which a rule of thumb in calendar days would miss.
    const then = Date.UTC(2026, 0, 6, 9); // Jan 5, 11pm in Hawaii
    const later = Date.UTC(2026, 5, 4, 13); // Jun 4, 3am in Hawaii
    await score(t, scholar.id, "ideas", then, [4, 4, 4]);
    await score(t, scholar.id, "ideas", later, [5, 5, 5], { current: true });
    const readings = byKey((await teacher.query(api.competencyScores.paceForScholar, {
      scholarId: scholar.id,
      framework: "humanities",
    })) as Readings);
    expect(readings.get("ideas")).toEqual(expect.objectContaining({ withheld: null, fromAt: then }));
  });

  test("scorings just short of five school months never crowd out the one that qualifies", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const now = Date.now();
    await score(t, scholar.id, "ideas", now - 175 * DAY, [4, 4, 4]);
    for (let i = 0; i < 12; i++) await score(t, scholar.id, "ideas", now - 140 * DAY + i * 3600_000, [4.5, 4.5, 4.5]);
    await score(t, scholar.id, "ideas", now, [5, 5, 5], { current: true });
    const readings = byKey((await teacher.query(api.competencyScores.paceForScholar, {
      scholarId: scholar.id,
      framework: "humanities",
    })) as Readings);
    expect(readings.get("ideas")).toEqual(expect.objectContaining({ withheld: null, fromAt: now - 175 * DAY }));
  });

  test("the first scoring named is the first with a level", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const now = Date.now();
    await score(t, scholar.id, "ideas", now - 60 * DAY, [], { noData: true });
    await score(t, scholar.id, "ideas", now - 30 * DAY, [4, 4, 4]);
    await score(t, scholar.id, "ideas", now, [5, 5, 5], { current: true });
    const readings = byKey((await teacher.query(api.competencyScores.paceForScholar, {
      scholarId: scholar.id,
      framework: "humanities",
    })) as Readings);
    expect(readings.get("ideas")).toEqual(expect.objectContaining({ withheld: "no_history", earliestAt: now - 30 * DAY }));
  });

  test("a scoring more than 400 days back is too far to compare", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const now = Date.now();
    await score(t, scholar.id, "ideas", now - 450 * DAY, [3, 3, 3]);
    await score(t, scholar.id, "ideas", now, [5, 5, 5], { current: true });
    const readings = byKey((await teacher.query(api.competencyScores.paceForScholar, {
      scholarId: scholar.id,
      framework: "humanities",
    })) as Readings);
    expect(readings.get("ideas")).toEqual(expect.objectContaining({ withheld: "no_history", earliestAt: now - 450 * DAY }));
  });

  test("another school's teacher is refused", async () => {
    const t = _make();
    const world = await worldJoinedLastYear(t);
    const foreign = await world.as.staffOf(world.schools[1]);
    await expect(
      foreign.query(api.competencyScores.paceForScholar, {
        scholarId: world.schools[0].scholars[0].id,
        framework: "humanities",
      }),
    ).rejects.toThrow();
  });
});
