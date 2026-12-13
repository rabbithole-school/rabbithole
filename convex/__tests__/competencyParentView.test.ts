// Reading and writing levels on the parent Reading & writing page:
// parents.childReadingWriting carries `competencies`, and the parent aide's
// read (readingWriting.forParentAide) carries the same:
// areas and Writing's traits with label, level, the strengths' and
// weaknesses' points (quoted spans stripped) and the pieces' title, kind and
// date. Never a quote, rationale, range, reason, override note or model. The
// pure shape helper leaves out what the app doesn't measure. Every person is
// made up (the makeWorld cast).

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { makeWorld } from "./factories/world";
import { parentCompetencyAreas, type ParentCompetencies, type ParentCompetencyArea } from "../competencyScores";
import { HUMANITIES } from "../../shared/competencyFrameworks";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const _make = () => convexTest(schema, modules);
type T = ReturnType<typeof _make>;

const LEAKY = {
  strengths: [
    { point: "Vivid detail", quote: "The lagoon shimmered like glass." },
    { point: "Strong verbs like “the reef glimmered”", quote: "The reef glimmered." },
    { point: "“and then and then”", quote: "and then and then" },
  ],
  weaknesses: [{ point: "Run-ons", quote: "and then and then" }],
  rationale: "Reads like a strong fourth grader.",
  notElicited: ["citing the text"],
  pieces: [
    {
      kind: "writing" as const,
      refId: "a1",
      sessionId: undefined,
      title: "Sea turtles",
      date: Date.UTC(2026, 10, 6, 12),
    },
  ],
  model: "claude-test",
};

/** Every key a graded area or trait carries (with a level). */
/** Narrow an area to the graded shape (a level or "not enough", with detail). */
function graded(area: ParentCompetencyArea) {
  if (area.status === "rated") throw new Error("expected a graded area");
  return area;
}

const LEAF_KEYS = ["key", "label", "level", "pieces", "status", "strengths", "workingOn"];
/** A level the framework gives a caveat (critical thinking) also carries the family's note. */
const NOTED_KEYS = [...LEAF_KEYS, "note"].sort();
const FAMILY_NOTE = "This tends to move with the writing level, because both come from the same work.";

async function recordPass(t: T, scholarId: Id<"users">, rows: Array<Record<string, unknown>>) {
  await t.run((ctx) =>
    ctx.runMutation(internal.competencyScores.recordPass, {
      scholarId,
      framework: "humanities",
      frameworkVersion: 1,
      evidenceHash: "h",
      scoredAt: Date.now() - 60 * 60 * 1000,
      rows: rows.map((r) => ({ ...LEAKY, ...r })) as never,
    }),
  );
}

const WRITING_TRAITS = [
  { competency: "ideas", status: "level", level: 4.5, low: 4, high: 5 },
  { competency: "organization", status: "level", level: 4 },
  { competency: "voice", status: "level", level: 5 },
  { competency: "word_choice", status: "level", level: 4 },
];

async function seed() {
  const t = _make();
  const world = await makeWorld(t, { schools: 2, scholarsPerSchool: 1, parentsPerSchool: 1, includePlatformAdmin: false });
  const school = world.schools[0];
  const scholar = school.scholars[0];
  await t.run((ctx) => ctx.db.patch(scholar.id, { gradeLevel: "3" }));
  await recordPass(t, scholar.id, [
    ...WRITING_TRAITS,
    { competency: "reading_comprehension", status: "level", level: 5.5, low: 5, high: 6 },
    { competency: "ct_analysis", status: "level", level: 4, low: 3.5, high: 4.5 },
    { competency: "ct_inference", status: "level", level: 5 },
  ]);
  return { t, world, school, scholar };
}

describe("parents.childReadingWriting competencies", () => {
  test("the old preview arg changes nothing, and the parent aide reads the same", async () => {
    const { t, world, school, scholar } = await seed();
    const asParent = await world.as.parent(school.parents[0]);
    const result = await asParent.query(api.parents.childReadingWriting, { scholarId: scholar.id });
    expect(result).toHaveProperty("competencies");
    // A tab loaded before the launch still sends `preview`; it is ignored.
    expect(await asParent.query(api.parents.childReadingWriting, { scholarId: scholar.id, preview: true })).toEqual(
      result,
    );
    const aide = await t.run((ctx) => ctx.runQuery(internal.readingWriting.forParentAide, { scholarId: scholar.id }));
    expect(aide?.competencies).toEqual(result.competencies);
  });

  test("exact keys at area and trait level, points stripped, no raw text", async () => {
    const { world, school, scholar } = await seed();
    const asParent = await world.as.parent(school.parents[0]);
    const result = await asParent.query(api.parents.childReadingWriting, { scholarId: scholar.id });
    const c = (result as unknown as { competencies: ParentCompetencies }).competencies;
    expect(Object.keys(c).sort()).toEqual(["areas", "dictates", "enrolledGradeRank"]);
    expect(c.dictates).toBe(false);
    expect(c.enrolledGradeRank).toBe(3);
    expect(c.areas.map((a) => a.key)).toEqual(["reading_comprehension", "writing", "critical_thinking"]);
    const comprehension = graded(c.areas[0]);
    const writing = graded(c.areas[1]);
    const detail = {
      strengths: ["Vivid detail", "Strong verbs like …"],
      workingOn: ["Run-ons"],
      pieces: [{ kind: "writing", title: "Sea turtles", date: LEAKY.pieces[0].date }],
    };
    expect(comprehension).toEqual({
      key: "reading_comprehension",
      label: "Reading comprehension",
      status: "level",
      level: 5.5,
      ...detail,
    });
    expect(Object.keys(comprehension).sort()).toEqual(LEAF_KEYS);
    // Writing: a roll-up, so no detail of its own, and its traits.
    expect(Object.keys(writing).sort()).toEqual([...LEAF_KEYS, "traits"].sort());
    expect(writing).toMatchObject({ status: "level", level: 4.5, strengths: [], workingOn: [], pieces: [] });
    const traits = writing.traits ?? [];
    expect(traits.map((t) => t.key)).toEqual([
      "ideas",
      "organization",
      "voice",
      "word_choice",
      "sentence_fluency",
      "conventions",
    ]);
    expect(traits[0]).toEqual({ key: "ideas", label: "Ideas", status: "level", level: 4.5, ...detail });
    for (const trait of traits.slice(0, 4)) expect(Object.keys(trait).sort()).toEqual(LEAF_KEYS);
    // A trait without a level: "not enough", no level key, empty lists.
    expect(traits[4]).toEqual({
      key: "sentence_fluency",
      label: "Sentence fluency",
      status: "not_enough",
      strengths: [],
      workingOn: [],
      pieces: [],
    });
    // Critical thinking: a roll-up from two of its three parts, (4 + 5) / 2 = 4.5,
    // opening to its parts like Writing, each carrying the family's caveat.
    const thinking = graded(c.areas[2]);
    expect(Object.keys(thinking).sort()).toEqual([...NOTED_KEYS, "traits"].sort());
    expect(thinking).toMatchObject({
      label: "Critical thinking",
      status: "level",
      level: 4.5,
      note: FAMILY_NOTE,
      strengths: [],
      pieces: [],
    });
    const parts = thinking.traits ?? [];
    expect(parts.map((p) => [p.key, p.status])).toEqual([
      ["ct_analysis", "level"],
      ["ct_evaluation", "not_enough"],
      ["ct_inference", "level"],
    ]);
    expect(parts[0]).toEqual({ key: "ct_analysis", label: "Analysis", status: "level", level: 4, ...detail, note: FAMILY_NOTE });
    expect(Object.keys(parts[0]).sort()).toEqual(NOTED_KEYS);
    expect(parts[1]).toEqual({
      key: "ct_evaluation",
      label: "Evaluation",
      status: "not_enough",
      strengths: [],
      workingOn: [],
      pieces: [],
    });
    for (const piece of [...comprehension.pieces, ...traits[0].pieces, ...parts[0].pieces]) {
      expect(Object.keys(piece).sort()).toEqual(["date", "kind", "title"]);
    }
    const json = JSON.stringify(c);
    for (const leak of [
      "lagoon",
      "glimmered",
      "then and then",
      "strong fourth",
      "citing",
      "claude-test",
      "refId",
      "sessionId",
      "link",
      "low",
      "high",
      "rationale",
      "notElicited",
      "noDataReason",
      "quote",
    ]) {
      expect(json).not.toContain(leak);
    }
  });

  test("dictates is true when the teacher set the write mode to voice", async () => {
    const { t, world, school, scholar } = await seed();
    await t.run((ctx) => ctx.db.patch(scholar.id, { writeMode: "voice" }));
    const asParent = await world.as.parent(school.parents[0]);
    const result = await asParent.query(api.parents.childReadingWriting, { scholarId: scholar.id });
    expect((result as unknown as { competencies: ParentCompetencies }).competencies.dictates).toBe(true);
  });

  test("a teacher's override shows through", async () => {
    const { t, world, school, scholar } = await seed();
    const row = await t.run((ctx) =>
      ctx.db
        .query("competencyScores")
        .filter((q) => q.eq(q.field("competency"), "reading_comprehension"))
        .first(),
    );
    const asTeacher = await world.as.staffOf(school);
    await asTeacher.mutation(api.competencyScores.setOverride, {
      scoreId: row!._id,
      level: 3,
      note: "Read the tide-pool passage with me",
    });
    const asParent = await world.as.parent(school.parents[0]);
    const result = await asParent.query(api.parents.childReadingWriting, { scholarId: scholar.id });
    const areas = (result as unknown as { competencies: ParentCompetencies }).competencies.areas;
    const comprehension = graded(areas.find((a) => a.key === "reading_comprehension")!);
    expect(comprehension.level).toBe(3);
    expect(Object.keys(comprehension).sort()).toEqual(LEAF_KEYS);
    const json = JSON.stringify(areas);
    for (const leak of ["tide-pool", "override", school.teacher.name]) expect(json).not.toContain(leak);
  });

  test("reading fluency: rated parts only, exactly key, label and rating", async () => {
    const { world, school, scholar } = await seed();
    const asTeacher = await world.as.staffOf(school);
    const rate = (competency: string, rating: "developing" | "in_progress" | "proficient") =>
      asTeacher.mutation(api.competencyScores.setRating, {
        scholarId: scholar.id,
        framework: "humanities",
        competency,
        rating,
        note: "Heard her read the lagoon passage aloud",
      });
    const asParent = await world.as.parent(school.parents[0]);
    const before = await asParent.query(api.parents.childReadingWriting, { scholarId: scholar.id });
    const keysOf = (r: unknown) =>
      (r as unknown as { competencies: ParentCompetencies }).competencies.areas.map((a) => a.key);
    expect(keysOf(before)).not.toContain("reading_fluency");

    await rate("fluency_prosody", "in_progress");
    await rate("fluency_accuracy", "proficient");
    const result = await asParent.query(api.parents.childReadingWriting, { scholarId: scholar.id });
    const areas = (result as unknown as { competencies: ParentCompetencies }).competencies.areas;
    expect(areas.map((a) => a.key)).toEqual(["reading_fluency", "reading_comprehension", "writing", "critical_thinking"]);
    const fluency = areas[0];
    expect(Object.keys(fluency).sort()).toEqual(["key", "label", "parts", "status"]);
    expect(fluency).toEqual({
      key: "reading_fluency",
      label: "Reading fluency",
      status: "rated",
      parts: [
        { key: "fluency_accuracy", label: "Accuracy", rating: "proficient" },
        { key: "fluency_prosody", label: "Prosody", rating: "in_progress" },
      ],
    });
    if (fluency.status !== "rated") throw new Error("expected a rated area");
    for (const part of fluency.parts) {
      expect(Object.keys(part).sort()).toEqual(["key", "label", "rating"]);
    }
    const json = JSON.stringify(areas);
    for (const leak of ["Heard her", "lagoon", "ratedBy", "ratedAt", school.teacher.name]) {
      expect(json).not.toContain(leak);
    }
  });

  test("a guardian of another family is still refused, with the richer shape on offer", async () => {
    const { world, school, scholar } = await seed();
    // The child's own guardian does get the detail…
    const own = await (await world.as.parent(school.parents[0])).query(api.parents.childReadingWriting, {
      scholarId: scholar.id,
    });
    expect(JSON.stringify(own)).toContain("Sea turtles");
    // …and another family's guardian gets nothing.
    const otherParent = await world.as.parent(world.schools[1].parents[0]);
    await expect(otherParent.query(api.parents.childReadingWriting, { scholarId: scholar.id })).rejects.toThrow();
  });
});

describe("parentCompetencyAreas (pure)", () => {
  const row = (competency: string, over: Partial<Doc<"competencyScores">> = {}) =>
    ({
      _id: `id-${competency}` as Id<"competencyScores">,
      _creationTime: 0,
      scholarId: "s" as Id<"users">,
      framework: "humanities",
      competency,
      status: "level",
      evidenceHash: "h",
      frameworkVersion: 1,
      scoredAt: 1,
      isSuperseded: false,
      pieceCount: 1,
      ...LEAKY,
      ...over,
    }) as Doc<"competencyScores">;

  test("none_yet areas are left out, parts sit only under their roll-up", () => {
    const stored = WRITING_TRAITS.map((r) => row(r.competency, { level: r.level }));
    const out = parentCompetencyAreas(HUMANITIES, stored, 4);
    expect(out.areas.map((a) => a.key)).toEqual(["reading_comprehension", "writing", "critical_thinking"]);
    const noneYet = HUMANITIES.competencies.filter((c) => c.evidence === "none_yet").map((c) => c.key);
    for (const key of noneYet) expect(out.areas.map((a) => a.key)).not.toContain(key);
    // Never scored → not enough; writing rolls up from four traits.
    expect(out.areas[0]).toEqual({
      key: "reading_comprehension",
      label: "Reading comprehension",
      status: "not_enough",
      strengths: [],
      workingOn: [],
      pieces: [],
    });
    expect(out.areas[1]).toMatchObject({ key: "writing", label: "Writing", status: "level", level: 4.5 });
  });

  test("critical thinking rolls up once two of its three parts have a level", () => {
    const thinkingWith = (levels: Record<string, number>) => {
      const stored = Object.entries(levels).map(([competency, level]) => row(competency, { level }));
      return graded(parentCompetencyAreas(HUMANITIES, stored, 4).areas.find((a) => a.key === "critical_thinking")!);
    };
    const one = thinkingWith({ ct_evaluation: 6 });
    expect(one).toMatchObject({ status: "not_enough" });
    expect(one).not.toHaveProperty("level");
    expect(one).not.toHaveProperty("note");
    expect(one.traits?.find((t) => t.key === "ct_evaluation")).toMatchObject({ level: 6, note: FAMILY_NOTE });
    expect(thinkingWith({ ct_analysis: 4, ct_evaluation: 5 })).toMatchObject({ status: "level", level: 4.5 });
    // (4 + 5 + 5) / 3 = 4.67 → 4.5
    expect(thinkingWith({ ct_analysis: 4, ct_evaluation: 5, ct_inference: 5 })).toMatchObject({ level: 4.5 });
  });

  test("dictates follows the argument and defaults to false", () => {
    expect(parentCompetencyAreas(HUMANITIES, [], 4).dictates).toBe(false);
    expect(parentCompetencyAreas(HUMANITIES, [], 4, [], true).dictates).toBe(true);
  });

  test("writing is not enough when fewer than four traits have a level", () => {
    const stored = WRITING_TRAITS.slice(0, 3).map((r) => row(r.competency, { level: r.level }));
    const out = parentCompetencyAreas(HUMANITIES, stored, null);
    expect(out.enrolledGradeRank).toBeNull();
    const writing = out.areas.find((a) => a.key === "writing");
    expect(writing).toMatchObject({ key: "writing", label: "Writing", status: "not_enough", strengths: [], pieces: [] });
    expect(writing).not.toHaveProperty("level");
    // The scored traits keep their own levels under a Writing that has none.
    const traits = writing && "traits" in writing ? (writing.traits ?? []) : [];
    expect(traits.filter((t) => t.status === "level").map((t) => t.key)).toEqual(["ideas", "organization", "voice"]);
  });
});
