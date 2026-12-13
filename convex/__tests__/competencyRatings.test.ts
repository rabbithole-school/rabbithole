// Teacher ratings of reading fluency's parts (competencyRatings): setRating
// refuses another school's teacher, a competency that isn't teacher-rated and
// a rating off the scale; a new rating supersedes the last (history kept); a
// clear leaves no current row; forScholar and forScholars return the rating
// beside the level rows, in framework order, with the parent's summary.
// Every person is made up (the makeWorld cast).

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { api } from "../_generated/api";
import { makeWorld } from "./factories/world";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const _make = () => convexTest(schema, modules);

async function seed() {
  const t = _make();
  const world = await makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false });
  const school = world.schools[0];
  const scholar = school.scholars[0];
  const teacher = await world.as.staffOf(school);
  return { t, world, school, scholar, teacher };
}

describe("competencyScores.setRating", () => {
  test("another school's teacher is refused", async () => {
    const { world, scholar } = await seed();
    const foreign = await world.as.staffOf(world.schools[1]);
    await expect(
      foreign.mutation(api.competencyScores.setRating, {
        scholarId: scholar.id,
        framework: "humanities",
        competency: "fluency_accuracy",
        rating: "proficient",
      }),
    ).rejects.toThrow();
  });

  test("refuses a competency that isn't teacher-rated, the parent, and a rating off the scale", async () => {
    const { scholar, teacher } = await seed();
    const set = (competency: string, rating: string) =>
      teacher.mutation(api.competencyScores.setRating, {
        scholarId: scholar.id,
        framework: "humanities",
        competency,
        rating: rating as "proficient",
      });
    await expect(set("ideas", "proficient")).rejects.toThrow(/isn't rated by teachers/);
    await expect(set("reading_fluency", "proficient")).rejects.toThrow(/isn't rated by teachers/);
    await expect(set("no_such_competency", "proficient")).rejects.toThrow();
    await expect(set("fluency_rate", "advanced")).rejects.toThrow();
  });

  test("a new rating supersedes the last, a clear leaves none current, and reads return the current one", async () => {
    const { t, school, scholar, teacher } = await seed();
    const set = (competency: string, rating: "developing" | "in_progress" | "proficient" | null, note?: string) =>
      teacher.mutation(api.competencyScores.setRating, {
        scholarId: scholar.id,
        framework: "humanities",
        competency,
        rating,
        ...(note !== undefined ? { note } : {}),
      });

    await set("fluency_accuracy", "developing");
    await set("fluency_accuracy", "proficient", "  Read the whole page cleanly  ");
    await set("fluency_rate", "in_progress");
    await set("fluency_prosody", "proficient");
    await set("fluency_prosody", null);

    const all = await t.run((ctx) => ctx.db.query("competencyRatings").collect());
    expect(all).toHaveLength(4);
    expect(all.filter((r) => !r.isSuperseded).map((r) => [r.competency, r.rating]).sort()).toEqual([
      ["fluency_accuracy", "proficient"],
      ["fluency_rate", "in_progress"],
    ]);
    expect(all.every((r) => r.institutionId === school.id && r.ratedBy === school.teacher.id)).toBe(true);

    const read = await teacher.query(api.competencyScores.forScholar, {
      scholarId: scholar.id,
      framework: "humanities",
      asOfMs: 0,
    });
    expect(read.rows.slice(0, 5).map((r) => r.competency)).toEqual([
      "reading_fluency",
      "fluency_accuracy",
      "fluency_automaticity",
      "fluency_rate",
      "fluency_prosody",
    ]);
    const row = (key: string) => read.rows.find((r) => r.competency === key)!;
    expect(row("reading_fluency")).toMatchObject({
      isRollup: true,
      status: "rated",
      level: null,
      rating: null,
      noDataReason: null,
      ratingSummary: { rated: 2, proficient: 1, total: 4 },
    });
    expect(row("fluency_accuracy")).toMatchObject({
      parent: "reading_fluency",
      evidence: "teacher",
      scale: "three_step",
      description: "Reads the words correctly.",
      status: "rated",
      level: null,
      rating: "proficient",
      rated: { note: "Read the whole page cleanly", byName: school.teacher.name, at: expect.any(Number) },
    });
    expect(row("fluency_prosody")).toMatchObject({ status: "no_data", noDataReason: "not_rated", rating: null, rated: null });
    // A model-scored row is untouched by ratings.
    expect(row("ideas")).toMatchObject({ evidence: "writing", scale: "grade", rating: null, ratingSummary: null });

    const matrix = await teacher.query(api.competencyScores.forScholars, {
      scholarIds: [scholar.id],
      framework: "humanities",
    });
    const cell = (key: string) => matrix.scholars[0].cells.find((c) => c.competency === key);
    expect(cell("fluency_accuracy")).toEqual({
      competency: "fluency_accuracy",
      status: "rated",
      level: null,
      noDataReason: null,
      notElicited: [],
      rating: "proficient",
      ratingSummary: null,
      suggestedRating: null,
    });
    expect(cell("fluency_prosody")).toMatchObject({ status: "no_data", noDataReason: "not_rated", rating: null });
    expect(cell("reading_fluency")).toMatchObject({
      status: "rated",
      rating: null,
      ratingSummary: { rated: 2, proficient: 1, total: 4 },
    });
    // The matrix gets no note and no rater.
    expect(JSON.stringify(matrix)).not.toContain("whole page");
  });

  test("with nothing rated, the parent reads as not rated", async () => {
    const { scholar, teacher } = await seed();
    const read = await teacher.query(api.competencyScores.forScholar, {
      scholarId: scholar.id,
      framework: "humanities",
      asOfMs: 0,
    });
    expect(read.rows.find((r) => r.competency === "reading_fluency")).toMatchObject({
      status: "no_data",
      noDataReason: "not_rated",
      ratingSummary: { rated: 0, proficient: 0, total: 4 },
    });
  });
});
