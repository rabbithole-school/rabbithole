/**
 * Pure arithmetic for competency levels (shared/competencyFrameworks.ts):
 * half-grade rounding, the median of independent scorer runs, the parent
 * roll-up, and which level a surface shows when a teacher has overridden one.
 * No clock, no database — web, native and server all read the same numbers.
 */

import { COMPETENCY_LEVEL_MAX, type CompetencyRating } from "./competencyFrameworks";

/** The class matrix (competencyScores.forScholars) reads at most this many scholars. */
export const MAX_MATRIX_SCHOLARS = 64;

/** Nearest half grade, clamped to the scale (0 … COMPETENCY_LEVEL_MAX). */
export function toHalfGrade(value: number): number {
  const clamped = Math.min(COMPETENCY_LEVEL_MAX, Math.max(0, value));
  return Math.round(clamped * 2) / 2;
}

/** True for 0, 0.5, … COMPETENCY_LEVEL_MAX. */
export function isHalfGrade(value: number): boolean {
  return (
    Number.isFinite(value) &&
    value >= 0 &&
    value <= COMPETENCY_LEVEL_MAX &&
    Number.isInteger(value * 2)
  );
}

/**
 * Median of the runs, on the half-grade scale. An even count averages the
 * middle two and rounds to the nearest half (2.5 and 3.5 → 3.0; 3 and 3.5 →
 * 3.5, since Math.round rounds .25 steps up).
 */
export function medianHalfGrade(levels: readonly number[]): number | null {
  if (levels.length === 0) return null;
  const sorted = [...levels].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return toHalfGrade(median);
}

/**
 * The index of the run whose level sits at the median (the closest one when an
 * even count's median falls between runs). Its strengths, weaknesses and
 * rationale are the ones stored, so the words match the number.
 */
export function medianRunIndex(levels: readonly number[]): number {
  const median = medianHalfGrade(levels);
  if (median === null) return -1;
  let best = 0;
  for (let i = 1; i < levels.length; i++) {
    if (Math.abs(levels[i] - median) < Math.abs(levels[best] - median)) best = i;
  }
  return best;
}

/**
 * A parent competency's level from its children's (effective) levels: the
 * mean rounded to the nearest half, only when at least `minChildren` of them
 * have one (the parent's `rollupMin` in the framework: four of Writing's six
 * traits, two of Critical thinking's three parts). Otherwise null — a parent
 * never reads as a low number because some of its parts are unmeasured.
 */
export function rollupLevel(
  childLevels: ReadonlyArray<number | null | undefined>,
  minChildren: number,
): number | null {
  const levels = childLevels.filter(
    (level): level is number => typeof level === "number" && Number.isFinite(level),
  );
  if (levels.length === 0 || levels.length < minChildren) return null;
  return toHalfGrade(levels.reduce((sum, level) => sum + level, 0) / levels.length);
}

/** The level a surface shows: a teacher's override wins over the model's. */
export function effectiveLevel(row: {
  level?: number | null;
  override?: { level: number } | null;
}): number | null {
  if (row.override) return row.override.level;
  return typeof row.level === "number" ? row.level : null;
}

// ── Display: half grades in words ───────────────────────────────────────────

/** A half grade as a table prints it: "K" below 1, then "1", "4½", "5". */
export function halfGradeText(level: number): string {
  const half = toHalfGrade(level);
  if (half < 1) return "K";
  const whole = Math.floor(half);
  return half === whole ? `${whole}` : `${whole}½`;
}

/** A count of half years: "½", "1", "1½", "2". */
function halfYearsText(years: number): string {
  const whole = Math.floor(years);
  const half = years - whole >= 0.5;
  if (whole === 0) return "½";
  return half ? `${whole}½` : `${whole}`;
}

/**
 * The distance from the grade equivalent in half years: "1½ years ahead",
 * "½ year behind", "On grade". `ahead` is true only when the rounded distance
 * is a real lead, so the green text and the words always agree.
 */
export function halfYearsFromGrade(
  level: number,
  gradeEquivalent: number,
): { text: string; ahead: boolean } {
  const delta = Math.round((level - gradeEquivalent) * 2) / 2;
  if (delta === 0) return { text: "On grade", ahead: false };
  const years = Math.abs(delta);
  const unit = years <= 1 ? "year" : "years";
  return { text: `${halfYearsText(years)} ${unit} ${delta > 0 ? "ahead" : "behind"}`, ahead: delta > 0 };
}

/**
 * The signed distance a class-matrix cell prints under its level, in half
 * steps with a true minus sign: "+1", "−½", "+1½", and "0" on grade. Rounds
 * the same way as `halfYearsFromGrade`, so the cell and the profile agree.
 */
export function halfStepDelta(level: number, gradeEquivalent: number): string {
  const delta = Math.round((level - gradeEquivalent) * 2) / 2;
  if (delta === 0) return "0";
  return `${delta > 0 ? "+" : "−"}${halfYearsText(Math.abs(delta))}`;
}

// ── Teacher ratings (the three-step scale) ──────────────────────────────────

/** A teacher-rated parent's summary: how many parts are rated, how many proficient. */
export interface RatingSummary {
  rated: number;
  proficient: number;
  /** How many parts the parent has. */
  total: number;
}

/** The summary of a parent's parts, from each part's current rating (null: not rated). */
export function ratingSummary(ratings: ReadonlyArray<CompetencyRating | null | undefined>): RatingSummary {
  return {
    rated: ratings.filter((r) => r != null).length,
    proficient: ratings.filter((r) => r === "proficient").length,
    total: ratings.length,
  };
}
