// The class-day clock with terms: a day outside every term is no school, so a
// window over summer counts only the term days on either side, the last
// school month in mid-August reaches back into May, and once the last term
// has ended there is no window until the next term is entered. A school with
// no terms keeps weekdays minus closures.

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import type { Id } from "../_generated/dataModel";
import { makeWorld } from "./factories/world";
import { PaceClock } from "../lib/paceWindow";
import { currentReportingPeriod } from "../mathPortrait";
import { CLASS_DAYS_PER_SCHOOL_MONTH } from "../../shared/schoolMonths";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const _make = () => convexTest(schema, modules);
type T = ReturnType<typeof _make>;

/** Midnight at the start of a day in Hawaii, the test schools' time zone. */
const hst = (y: number, m: number, d: number, hour = 0) => Date.UTC(y, m - 1, d, 10 + hour);

async function addTerm(
  t: T,
  institutionId: Id<"institutions"> | undefined,
  label: string,
  startsAt: number,
  endsAt: number,
) {
  await t.run(async (ctx) => {
    await ctx.db.insert("reportingPeriods", { label, startsAt, endsAt, status: "upcoming", institutionId });
  });
}

/** Spring 2027 (Jan 5 – May 26) and Fall 2027 (Aug 11 – Dec 17), stored as the seed stores them. */
async function schoolYear(t: T, institutionId: Id<"institutions"> | undefined, withFall = true) {
  await addTerm(t, institutionId, "Spring 2027", hst(2027, 1, 5), hst(2027, 5, 27));
  if (withFall) await addTerm(t, institutionId, "Fall 2027", hst(2027, 8, 11), hst(2027, 12, 18));
}

describe("PaceClock with terms", () => {
  test("a window over summer counts only the term days on either side", async () => {
    const t = _make();
    const world = await makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false });
    const school = world.schools[0].id;
    await schoolYear(t, school);
    const months = await t.run((ctx) =>
      new PaceClock(ctx, hst(2027, 8, 20, 12)).schoolMonthsBetween(school, hst(2027, 5, 3, 9), hst(2027, 8, 20, 12)),
    );
    // May 3–26 is 18 class days and Aug 11–20 is 8.
    expect(months).toBeCloseTo(26 / CLASS_DAYS_PER_SCHOOL_MONTH);
  });

  test("the last school month in mid-August reaches back into May", async () => {
    const t = _make();
    const world = await makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false });
    const school = world.schools[0].id;
    await schoolYear(t, school);
    const window = await t.run((ctx) => new PaceClock(ctx, hst(2027, 8, 18, 12)).lastSchoolMonth(school, 0));
    // Aug 11–18 holds 6 class days; the other 16 run back from May 26 to May 5.
    expect(window).toEqual(
      expect.objectContaining({ startMs: hst(2027, 5, 5), schoolMonths: 22 / CLASS_DAYS_PER_SCHOOL_MONTH }),
    );
  });

  test("after the last term there is no window until the next term is entered", async () => {
    const t = _make();
    const world = await makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false });
    const school = world.schools[0].id;
    await schoolYear(t, school, false);
    for (const now of [hst(2027, 7, 1, 12), hst(2027, 8, 18, 12)]) {
      expect(await t.run((ctx) => new PaceClock(ctx, now).lastSchoolMonth(school, 0))).toBeNull();
    }
    // The last day of the term still has one.
    expect(await t.run((ctx) => new PaceClock(ctx, hst(2027, 5, 26, 12)).lastSchoolMonth(school, 0))).not.toBeNull();
  });

  test("a school with no terms counts weekdays minus closures", async () => {
    const t = _make();
    const world = await makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false });
    // Only the other school has terms.
    await schoolYear(t, world.schools[1].id);
    const school = world.schools[0].id;
    const months = await t.run((ctx) =>
      new PaceClock(ctx, hst(2027, 8, 20, 12)).schoolMonthsBetween(school, hst(2027, 5, 3, 9), hst(2027, 8, 20, 12)),
    );
    expect(months).toBeCloseTo(80 / CLASS_DAYS_PER_SCHOOL_MONTH);
    expect(await t.run((ctx) => new PaceClock(ctx, hst(2027, 7, 1, 12)).lastSchoolMonth(school, 0))).not.toBeNull();
  });

  test("a term with no school set is the primary school's", async () => {
    const t = _make();
    const world = await makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false });
    await schoolYear(t, undefined, false);
    const now = hst(2027, 7, 1, 12);
    const [primary, other] = world.schools.map((s) => s.id);
    expect(await t.run((ctx) => new PaceClock(ctx, now).lastSchoolMonth(primary, 0))).toBeNull();
    expect(await t.run((ctx) => new PaceClock(ctx, now).lastSchoolMonth(other, 0))).not.toBeNull();
    // An unknown school never borrows the primary school's terms.
    expect(await t.run((ctx) => new PaceClock(ctx, now).lastSchoolMonth(undefined, 0))).not.toBeNull();
  });
});

describe("the current term", () => {
  test("a term with no school set is the primary school's, as the clock reads it", async () => {
    const t = _make();
    const world = await makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false });
    await t.run(async (ctx) => {
      await ctx.db.insert("reportingPeriods", {
        label: "Spring 2027",
        startsAt: hst(2027, 1, 5),
        endsAt: hst(2027, 5, 27),
        status: "open",
      });
    });
    const now = hst(2027, 2, 1, 12);
    const [primary, other] = world.schools.map((s) => s.id);
    const label = (institutionId: Id<"institutions"> | undefined) =>
      t.run(async (ctx) => (await currentReportingPeriod(ctx.db, institutionId, now))?.label ?? null);
    expect(await label(primary)).toBe("Spring 2027");
    expect(await label(other)).toBeNull();
  });
});
