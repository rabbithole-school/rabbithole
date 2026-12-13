/**
 * masteryLevelColor — THE one shared color scale for a mastery-grade-level
 * number (`mathLevel`, the portrait's grade), imported by both the matrix
 * column header aggregate and each per-domain cell so they can never draw
 * the same quantity in two different colors (product-taste rule T1).
 *
 * Colors the level RELATIVE to the scholar's Grade Equivalent
 * (`shared/gradeEquivalent.ts`: enrolled grade + school month, e.g. 3.4 for a third
 * grader in November) — Δ = level − GE — reusing the app's EXISTING
 * green→teal mastery vocabulary rather than minting a second palette: fluent
 * green already means "mastered" and overlearned teal already means "beyond
 * fluent, durable," so above-grade mastery reads in the same hue that already
 * carries that meaning elsewhere in the app.
 *
 * BANDS (T6 — calibrated against the two definitions, TRA-143):
 *   Δ < AT_GRADE_DELTA_FLOOR (−0.5)          → "below"     quiet slate
 *   −0.5 ≤ Δ ≤ AT_GRADE_DELTA_CEILING (+0.5) → "at"        fluent green
 *   +0.5 < Δ ≤ ABOVE_DELTA_CEILING (+1.5)    → "above"     overlearned teal
 *   Δ > +1.5                                 → "wellAbove" deep teal
 *
 * WHY ON GRADE IS CENTRED ON ZERO. Both sides of Δ share a zero:
 *   - the mastery level is F + f for a child who has covered every grade
 *     below F and fraction f of grade F (`mathLevel`: grades up to 3 covered
 *     plus 60% of grade 4 is 4.6);
 *   - the GE is G + m for a child enrolled in grade G, m school months in
 *     (`shared/gradeEquivalent.ts`: Aug .1 … Apr .9).
 * So a child whose mastery keeps pace with the school year reads Δ ≈ 0. The
 * "at" band keeps the one-grade width the earlier birthday-anchored bands
 * were calibrated to (−2 … −1, centred on the −1.5 offset between that
 * anchor's zero and the level's), now centred where both zeros meet: ±0.5 is
 * five school months either side. "above" is up to one more grade of reach;
 * "wellAbove" is more than a grade and a half past the enrolled grade.
 *
 * below is deliberately NOT red: red is reserved for the `struggling` band
 * (an engaged-but-failing signal) elsewhere in the mastery vocabulary, and a
 * below-grade reading here is a learner↔concept "not yet," never a
 * learner↔learner deficit — see the pedagogy doctrine on "gap" framing.
 *
 * MISSING ANCHOR (no recognisable enrolled grade, so no GE): the
 * grade-relative tint is null (a neutral cell) and `masteryLevelToneLabel`
 * returns null — without an anchor this module makes no relative
 * "ahead/behind" CLAIM, and UI copy must use that null to omit any
 * grade-relative wording. "absolute" mode still colours the raw level.
 */

import {
  ABOVE_DELTA_CEILING,
  AT_GRADE_DELTA_CEILING,
  AT_GRADE_DELTA_FLOOR,
  GRADE_RELATIVE_BAND_WORDS,
  gradeRelativeBand,
  levelDelta,
  type GradeRelativeBand,
} from "@/shared/gradeEquivalent";
import type { CompetencyRating } from "@/shared/competencyFrameworks";

// The cut-offs and the classifier live in `shared/gradeEquivalent.ts`, so the
// portrait's overall level, the staff aide and the parent report band a level
// exactly as this tint does.
export { ABOVE_DELTA_CEILING, AT_GRADE_DELTA_CEILING, AT_GRADE_DELTA_FLOOR, levelDelta };

// The signed Δ under a level, 1dp, tabular, with a true minus sign: "0.0"
// for an on-the-nose match (no sign), "+0.2" / "−2.6" otherwise. The teacher
// matrix cell and the parent Math table print it the same way.
export function formatCellDelta(level: number, gradeEquivalent: number): string {
  const rounded = levelDelta(level, gradeEquivalent);
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "";
  return `${sign}${Math.abs(rounded).toFixed(1)}`;
}

export type MasteryLevelTone = "below" | "at" | "above" | "wellAbove";

const TONE_OF_BAND: Record<GradeRelativeBand, MasteryLevelTone> = {
  behind: "below",
  onPace: "at",
  ahead: "above",
  farAhead: "wellAbove",
};

export function masteryLevelTone(
  level: number,
  gradeEquivalent: number,
): MasteryLevelTone {
  return TONE_OF_BAND[gradeRelativeBand(levelDelta(level, gradeEquivalent))];
}

/**
 * The aria/tooltip word for a tone, e.g. "on grade". Returns null when the
 * grade equivalent is null (no relative claim without an anchor) — callers
 * must treat null as "omit any grade-relative wording", not fall back to
 * "on grade".
 */
export function masteryLevelToneLabel(
  level: number,
  gradeEquivalent: number | null,
): string | null {
  if (gradeEquivalent === null) return null;

  return GRADE_RELATIVE_BAND_WORDS[gradeRelativeBand(levelDelta(level, gradeEquivalent))];
}

/**
 * The three lenses every Skills class matrix (Math, Reading & writing,
 * Science) colours its cells by, picked by the one legend toggle
 * (components/skills/levelColoring.tsx). Each lens has its own hue family so
 * a glance tells which one is on (Andy, 2026-12-10):
 *
 *   - **"gradeRelative"** (default), greens: four DIVERGING washes of the
 *     `masteryLevelTone` bands, keyed on Δ = level − GE. When the GE is
 *     `null` (no enrolled grade on file), the cell is left unwashed rather
 *     than faking a relative claim we cannot make.
 *   - **"absolute"**, blues: a five-band SEQUENTIAL ramp over the raw level,
 *     the GE ignored — "equal numbers get equal colours", so a colour block IS
 *     an instructional group (§4.3). Level 2.x means working in grade 2, so
 *     the K–1 / 2–3 / 4–5 / 6–7 / 8+ bands name the grades being worked in.
 *   - **"pace"**, purples: a SEQUENTIAL ramp over the learned pace (months of
 *     material learned per month of school, shared/paceLens.ts). The bands
 *     double from the standard pace of 1×, so the scale is symmetric around
 *     "a grade a year" and names no cut-off of its own. A cell with no pace
 *     (too little evidence) is unwashed.
 *
 * Callers pick the text colour separately (always neutral navy for the
 * level; dark grey for the Δ on the light grade-relative washes, navy for the
 * pace on the purples) — these functions only ever return the background.
 */
export type LevelColoringMode = "gradeRelative" | "absolute" | "pace";
/** The lenses that colour a LEVEL; pace colours the pace (`paceTint`). */
export type LevelTintMode = Exclude<LevelColoringMode, "pace">;

// Grade-relative background washes, one per tone: slate (not-yet, never
// deficit red), fluent green, overlearned teal, deep teal.
const TINT_BEHIND = "#e6eaef";
const TINT_ON_GRADE = "#dcf3e6";
const TINT_AHEAD = "#cfece7";
const TINT_FAR_AHEAD = "#bfe6de";

// Absolute mode: five sequential blues over the raw K–8 level.
const TINT_ABSOLUTE_K1 = "#edf4fd"; // level < 2
const TINT_ABSOLUTE_23 = "#d3e4f8"; // 2 ≤ level < 4
const TINT_ABSOLUTE_45 = "#aecdf1"; // 4 ≤ level < 6
const TINT_ABSOLUTE_67 = "#82b0e5"; // 6 ≤ level < 8
const TINT_ABSOLUTE_8PLUS = "#5e95d8"; // level ≥ 8

export function masteryLevelTint(
  level: number,
  gradeEquivalent: number | null,
  mode: LevelTintMode,
): string | null {
  if (mode === "absolute") {
    if (level < 2) return TINT_ABSOLUTE_K1;
    if (level < 4) return TINT_ABSOLUTE_23;
    if (level < 6) return TINT_ABSOLUTE_45;
    if (level < 8) return TINT_ABSOLUTE_67;
    return TINT_ABSOLUTE_8PLUS;
  }

  if (gradeEquivalent === null) return null; // no anchor — never fake a relative claim

  switch (masteryLevelTone(level, gradeEquivalent)) {
    case "below":
      return TINT_BEHIND;
    case "at":
      return TINT_ON_GRADE;
    case "above":
      return TINT_AHEAD;
    case "wellAbove":
      return TINT_FAR_AHEAD;
  }
}

/**
 * The pace lens's bands, slowest first: each band's upper bound (exclusive),
 * its wash and its legend label. Doubling steps either side of 1×.
 */
export const PACE_BANDS: readonly { below: number; tint: string; label: string }[] = [
  { below: 0.5, tint: "#f6f0fc", label: "under ½×" },
  { below: 1, tint: "#eadcf8", label: "½–1×" },
  { below: 2, tint: "#d9c0f2", label: "1–2×" },
  { below: 4, tint: "#c39fe9", label: "2–4×" },
  { below: Infinity, tint: "#ae84de", label: "4×+" },
];

/** A pace's wash, or null for no pace (an unwashed cell). */
export function paceTint(pace: number | null): string | null {
  if (pace === null || !Number.isFinite(pace)) return null;
  return PACE_BANDS.find((band) => pace < band.below)!.tint;
}

// ── Teacher ratings (the three-step scale) ──────────────────────────────────

/**
 * competencyRatingColors — the one colour for a teacher's three-step rating
 * (shared/competencyFrameworks.ts → COMPETENCY_RATINGS), wherever it is
 * drawn: the profile pill, the class-matrix cell, the panel.
 *
 * Deliberately NOT `masteryLevelTint`: that wash means distance from the
 * grade equivalent, and a rating is no grade (one hue, one meaning). Three
 * calm steps in the same family: Developing a neutral gray (a "not yet",
 * never red), In progress a light green, Proficient the on-grade green. Text
 * rides the same family and clears WCAG AA (4.5:1) on its own wash
 * (masteryLevelColor.test.ts → competencyRatingColors).
 */
export const COMPETENCY_RATING_COLORS: Record<CompetencyRating, { bg: string; fg: string }> = {
  developing: { bg: "#eceef1", fg: "#3d4451" },
  in_progress: { bg: "#ecf8f1", fg: "#1f6a43" },
  proficient: { bg: TINT_ON_GRADE, fg: "#17573a" },
};

export function competencyRatingColors(rating: CompetencyRating): { bg: string; fg: string } {
  return COMPETENCY_RATING_COLORS[rating];
}
