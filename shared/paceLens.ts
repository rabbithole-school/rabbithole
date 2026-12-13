/**
 * The Pace lens on the Skills pages (Math, Reading & writing, Science): one
 * reading per matrix cell, months of material newly learned in the last school
 * month ÷ months of school in it. 3× means three months of material learned in
 * the last month of school (Andy, 2026-12-10). Only learning counts: an item a
 * scholar already knew when it first showed up is evidence, never months.
 *
 * Each subject supplies its own evidence (convex/cohortPractice.ts
 * paceForScholar for math skills, convex/scienceStandards.ts paceForScholar
 * for NGSS expectations); this module holds what they share: the shape of a
 * reading, the floor below which no pace is stated, and the words a teacher
 * reads. The colour is components/practice/masteryLevelColor.ts `paceTint`.
 * The clock is shared/schoolMonths.ts (class days). Scored levels (Reading &
 * writing, the Science categories) have no items to count; their pace
 * compares two scorings instead (convex/competencyScores.ts paceForScholar,
 * the second half of this file).
 *
 * Teacher-facing only. Nothing a parent reads shows a pace (Andy, 2026-12-10).
 */

import { MIN_FLUENT_SKILLS_FOR_PACE } from "./mathPace";

/**
 * Fewer items than this in the window, and no pace is stated: today's math
 * floor (shared/mathPace.ts, set on a term of data), applied to every
 * subject's evidence so one rule reads the same everywhere. A pace resting on
 * two items jumps a whole multiple when one more lands a day later.
 */
export const MIN_ITEMS_FOR_PACE = MIN_FLUENT_SKILLS_FOR_PACE;

/** Why a cell has no pace: too few items, less than a school month to
 *  measure, or (on the page) the read itself failed. */
export type PaceWithheld = "few_items" | "short_window" | "unavailable";

export interface PaceReading {
  /** learnedMonths ÷ schoolMonths, or null when withheld. */
  pace: number | null;
  withheld: PaceWithheld | null;
  /** Months of material in the items learned in the window. */
  learnedMonths: number;
  /** Items learned in the window (misses or a wrong idea on the way). */
  learned: number;
  /** Items that showed up in the window already known. */
  known: number;
  /** School months in the window (class days, shared/schoolMonths.ts). */
  schoolMonths: number;
}

/** Below this much school the window is too short to call a pace. */
export const MIN_SCHOOL_MONTHS_FOR_LENS = 1;

/** A reading from its counts: the one place the floor and the division happen. */
export function paceReading(counts: {
  learnedMonths: number;
  learned: number;
  known: number;
  schoolMonths: number;
}): PaceReading {
  // The last school month is 22 class days, a hair over one school month;
  // anything under that is a scholar who joined inside the window.
  const withheld: PaceWithheld | null =
    counts.schoolMonths < MIN_SCHOOL_MONTHS_FOR_LENS - 1e-9
      ? "short_window"
      : counts.learned + counts.known < MIN_ITEMS_FOR_PACE
        ? "few_items"
        : null;
  return {
    ...counts,
    withheld,
    pace: withheld === null ? counts.learnedMonths / counts.schoolMonths : null,
  };
}

/** "1.4×", "0×", "12×": one decimal under 10, whole numbers above. */
export function formatPace(pace: number): string {
  if (pace <= 0) return "0×";
  if (pace < 10) return `${(Math.round(pace * 10) / 10).toFixed(1).replace(/\.0$/, "")}×`;
  return `${Math.round(pace)}×`;
}

/** "1.4 months", "0.6 months", "1 month". */
function monthsText(months: number): string {
  const rounded = Math.round(months * 10) / 10;
  return `${rounded.toFixed(1).replace(/\.0$/, "")} month${rounded === 1 ? "" : "s"}`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Science's pace counts every idea shown for the first time, known or not,
 * because nothing records a "not yet" before it (convex/scienceStandards.ts,
 * sciencePaceTallies). The science key carries this under an asterisk.
 */
export const SCIENCE_PACE_CAVEAT =
  "We don't run check-ins for science, so science pace counts every idea shown for the first time, " +
  "even one a scholar already knew, and may be unreliable.";

export type PaceSubject = "math" | "science";

/** The items each subject counts, in a teacher's words. */
const ITEM_WORDS: Record<
  PaceSubject,
  {
    learned: (n: number) => string;
    /** Items that turned up already known; science counts none (see above). */
    known?: (n: number) => string;
    shortfall: string;
    /** The asterisk's short form, after the pace in a cell or panel. */
    caveat?: string;
  }
> = {
  math: {
    learned: (n) => `${plural(n, "skill", "skills")} new to them`,
    known: (n) => `${n} more went fluent already known`,
    shortfall: "skills turned fluent",
  },
  science: {
    learned: (n) => `${plural(n, "idea", "ideas")} shown for the first time`,
    shortfall: "ideas newly shown",
    caveat: "we don't run check-ins for science, so this may be unreliable",
  },
};

/**
 * What a pace cell's title says about its pace, as one clause with no final
 * full stop, so a caller can follow it on.
 */
export function paceCellReadout(
  subject: PaceSubject,
  reading: PaceReading | null | undefined,
  /** The window, as the shortfall names it: the matrix cell's month by default. */
  windowWords = "the last school month",
): string {
  const words = ITEM_WORDS[subject];
  if (!reading) return "no pace yet";
  if (reading.withheld === "unavailable") return "the pace couldn't be read just now; reload to try again";
  if (reading.withheld === "short_window") {
    // A scholar who joined inside the window, or a term not a month old yet.
    return "no pace yet: under a school month of class to read it over";
  }
  if (reading.withheld === "few_items" || reading.pace === null) {
    const have = reading.learned + reading.known;
    return `no pace yet: it needs ${MIN_ITEMS_FOR_PACE} ${words.shortfall} in ${windowWords}, and there ${have === 1 ? "is" : "are"} ${have}`;
  }
  const known = words.known && reading.known > 0 ? `; ${words.known(reading.known)}` : "";
  const caveat = words.caveat ? ` (*${words.caveat})` : "";
  return (
    `${formatPace(reading.pace)} pace${words.caveat ? "*" : ""}, about ${monthsText(reading.learnedMonths)} of ` +
    `material learned in ${monthsText(reading.schoolMonths)} of school, from ${words.learned(reading.learned)}${known}${caveat}`
  );
}

/** A pace query that failed: shown as a dash that says so on hover, never as
 *  "too little evidence". */
export const PACE_READ_FAILED: PaceReading = {
  pace: null,
  withheld: "unavailable",
  learnedMonths: 0,
  learned: 0,
  known: 0,
  schoolMonths: 0,
};

// ── Scored levels: Reading & writing and the Science categories ────────────

/**
 * A scored level has no items to count over a month: the scorer reads a
 * scholar's work and places them on a half-grade ladder (convex/competencyScoring.ts).
 * Its pace compares two scorings at least this many school months apart
 * (Andy, 2026-12-10, decision board card "scored-levels"), scored monthly by
 * convex/competencyScoringCron.ts.
 */
export const MIN_SCHOOL_MONTHS_BETWEEN_SCORINGS = 5;

/** Material in a grade, in school months, as math and science count it. */
export const SCHOOL_MONTHS_PER_GRADE = 10;

/**
 * Why a scored cell has no pace: no earlier scoring with the same rubric far
 * enough back, a roll-up with too few parts that have one, or (on the page)
 * the read itself failed.
 */
export type ScoredPaceWithheld = "no_history" | "few_parts" | "unavailable";

export interface ScoredPaceReading {
  /** Growth ÷ school months, never below 0; null when withheld. */
  pace: number | null;
  withheld: ScoredPaceWithheld | null;
  /** (later level − earlier level) × 10: months of material, negative when the later scoring read lower. */
  learnedMonths: number;
  /** School months between the two scorings, on the class-day clock. */
  schoolMonths: number;
  /** When the two scorings compared were made; null on a roll-up or a withheld cell. */
  fromAt: number | null;
  toAt: number | null;
  /** no_history: the earliest scoring with this rubric, if there is one. */
  earliestAt: number | null;
  /** A roll-up (Writing, Critical thinking): its parts with a pace, and how many it needs. */
  parts?: { have: number; need: number };
}

/** A scored pace query that failed: a dash that says so on hover. */
export const SCORED_PACE_READ_FAILED: ScoredPaceReading = {
  pace: null,
  withheld: "unavailable",
  learnedMonths: 0,
  schoolMonths: 0,
  fromAt: null,
  toAt: null,
  earliestAt: null,
};

function dayText(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const SCORED_PACE_RULE =
  `pace compares two scorings with the same rubric at least ${MIN_SCHOOL_MONTHS_BETWEEN_SCORINGS} school months apart`;

/** What a scored cell's title says about its pace, one clause with no final full stop. */
export function scoredPaceCellReadout(reading: ScoredPaceReading | null | undefined): string {
  if (!reading) return "no pace yet";
  if (reading.withheld === "unavailable") return "the pace couldn't be read just now; reload to try again";
  if (reading.withheld === "few_parts" && reading.parts) {
    return (
      `no pace yet: this averages its parts' paces and needs ${reading.parts.need} of them, ` +
      `with ${reading.parts.have} so far`
    );
  }
  if (reading.withheld !== null || reading.pace === null) {
    return reading.earliestAt === null
      ? `no pace yet: ${SCORED_PACE_RULE}`
      : `no pace yet: ${SCORED_PACE_RULE}, and the first was on ${dayText(reading.earliestAt)}`;
  }
  if (reading.parts) return `${formatPace(reading.pace)} pace, the average of its ${reading.parts.have} parts`;
  const between =
    reading.fromAt !== null && reading.toAt !== null
      ? ` between the scorings on ${dayText(reading.fromAt)} and ${dayText(reading.toAt)}`
      : "";
  if (reading.learnedMonths <= 0) return `0× pace: the level read no higher${between}`;
  return (
    `${formatPace(reading.pace)} pace, about ${monthsText(reading.learnedMonths)} of material ` +
    `in ${monthsText(reading.schoolMonths)} of school${between}`
  );
}
