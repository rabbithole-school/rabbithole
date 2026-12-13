// The monthly competency scoring pass, in convex-test: an enrolled scholar gets
// one scheduled pass per framework, suspended schools, visitors and withdrawn
// scholars get none, a pair scored a minute ago is skipped, and passes start
// 30 s apart. The scheduled scoreScholar actions are never run (they call the
// model): the tests only read the scheduler's table.

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { makeWorld } from "./factories/world";
import { MONTHLY_SCORING_SPACING_MS } from "../competencyScoringCron";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const _make = () => convexTest(schema, modules);
type T = ReturnType<typeof _make>;

async function scheduledPasses(t: T) {
  // Run the batches the cron scheduled (they only schedule), never the passes.
  const batches = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
  for (const batch of batches.filter((r) => r.name.includes("competencyScoringCron:schedulePasses"))) {
    await t.mutation(
      internal.competencyScoringCron.schedulePasses,
      batch.args[0] as { pairs: Array<{ scholarId: Id<"users">; framework: string }>; firstAt: number },
    );
  }
  const rows = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return rows
    .filter((r) => r.name.includes("competencyScoring:scoreScholar"))
    .map((r) => ({
      scholarId: (r.args[0] as { scholarId: Id<"users"> }).scholarId,
      framework: (r.args[0] as { framework: string }).framework,
      at: r.scheduledTime,
    }));
}

async function seedScore(t: T, scholarId: Id<"users">, framework: string, scoredAt: number) {
  await t.run(async (ctx) => {
    await ctx.db.insert("competencyScores", {
      scholarId,
      framework,
      competency: "x",
      status: "no_data",
      strengths: [],
      weaknesses: [],
      notElicited: [],
      pieces: [],
      pieceCount: 0,
      evidenceHash: "h",
      model: "test",
      frameworkVersion: 1,
      scoredAt,
      isSuperseded: false,
    });
  });
}

describe("scheduleMonthlyScoring", () => {
  test("an enrolled scholar gets one pass per framework", async () => {
    const t = _make();
    const w = await makeWorld(t, { schools: 1, scholarsPerSchool: 1, parentsPerSchool: 0 });
    const scholar = w.schools[0].scholars[0];
    const result = await t.mutation(internal.competencyScoringCron.scheduleMonthlyScoring, {});
    expect(result).toEqual({ pairs: 2 });
    const passes = await scheduledPasses(t);
    expect(passes.map((p) => p.scholarId)).toEqual([scholar.id, scholar.id]);
    expect(passes.map((p) => p.framework).sort()).toEqual(["humanities", "science"]);
  });

  test("a suspended school's scholars get none", async () => {
    const t = _make();
    const w = await makeWorld(t, { schools: 2, scholarsPerSchool: 1, parentsPerSchool: 0 });
    await t.run(async (ctx) => ctx.db.patch(w.schools[1].id, { disabledAt: Date.now() }));
    const result = await t.mutation(internal.competencyScoringCron.scheduleMonthlyScoring, {});
    expect(result.pairs).toBe(2);
    const ids = new Set((await scheduledPasses(t)).map((p) => p.scholarId));
    expect([...ids]).toEqual([w.schools[0].scholars[0].id]);
  });

  test("visitors and withdrawn scholars get none", async () => {
    const t = _make();
    const w = await makeWorld(t, { schools: 1, scholarsPerSchool: 3, parentsPerSchool: 0 });
    const [enrolled, visitor, withdrawn] = w.schools[0].scholars;
    await t.run(async (ctx) => {
      await ctx.db.patch(visitor.id, { enrollmentStanding: "visitor" });
      await ctx.db.patch(withdrawn.id, { withdrawnOn: "2026-11-14" });
    });
    await t.mutation(internal.competencyScoringCron.scheduleMonthlyScoring, {});
    const ids = new Set((await scheduledPasses(t)).map((p) => p.scholarId));
    expect([...ids]).toEqual([enrolled.id]);
  });

  test("a framework scored a minute ago is skipped, the other is not", async () => {
    const t = _make();
    const w = await makeWorld(t, { schools: 1, scholarsPerSchool: 1, parentsPerSchool: 0 });
    const scholar = w.schools[0].scholars[0];
    await seedScore(t, scholar.id, "science", Date.now() - 60_000);
    const result = await t.mutation(internal.competencyScoringCron.scheduleMonthlyScoring, {});
    expect(result).toEqual({ pairs: 2 });
    const passes = await scheduledPasses(t);
    expect(passes.map((p) => p.framework)).toEqual(["humanities"]);
  });

  test("passes start 30 seconds apart", async () => {
    const t = _make();
    await makeWorld(t, { schools: 1, scholarsPerSchool: 2, parentsPerSchool: 0 });
    await t.mutation(internal.competencyScoringCron.scheduleMonthlyScoring, {});
    const times = (await scheduledPasses(t)).map((p) => p.at).sort((a, b) => a - b);
    expect(times).toHaveLength(4);
    for (let i = 1; i < times.length; i++) {
      // Allow a few ms of clock drift between the schedule calls.
      expect(Math.abs(times[i] - times[i - 1] - MONTHLY_SCORING_SPACING_MS)).toBeLessThan(500);
    }
  });
});
