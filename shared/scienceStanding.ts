/**
 * Where a scholar stands on the NGSS science performance expectations: the
 * rules behind the teacher Science page (Skills › Science) and its query
 * (convex/scienceStandards.ts).
 *
 * The record is the science tagger's links from mastery notes to expectations
 * (masteryObservations.standardIds, written by convex/standardsMapper.ts).
 * Science has no practice engine and no competency scorer, so these tags are
 * the only source.
 *
 * Expectations are counted per NGSS band (kindergarten, grades 1–5 one by
 * one, and middle school as one band, the way NGSS writes them) and per
 * strand. The K–2 and 3–5 engineering bands aren't imported yet
 * (lib/ngssK8.ts), and the tagger never offers high school, so neither has a
 * band here.
 */

export const SCIENCE_BANDS = [
  { key: "K", label: "Kindergarten" },
  { key: "1", label: "Grade 1" },
  { key: "2", label: "Grade 2" },
  { key: "3", label: "Grade 3" },
  { key: "4", label: "Grade 4" },
  { key: "5", label: "Grade 5" },
  { key: "MS", label: "Middle school" },
] as const;

export type ScienceBand = (typeof SCIENCE_BANDS)[number]["key"];

const BAND_CODE = /^(K|[1-5]|MS)-(?:PS|LS|ESS|ETS)\d-\d+$/;

/** The band an NGSS expectation code belongs to, or null for any other code. */
export function scienceBandOf(code: string | null | undefined): ScienceBand | null {
  const match = code ? BAND_CODE.exec(code) : null;
  return match ? (match[1] as ScienceBand) : null;
}

/** The band a scholar's grade tag ("K"…"8") falls in; grades 6–8 share middle school. */
export function scienceBandForGrade(gradeLevel: string | null | undefined): ScienceBand | null {
  const grade = gradeLevel?.trim().toUpperCase();
  if (!grade) return null;
  if (grade === "K" || grade === "TK") return "K";
  if (["1", "2", "3", "4", "5"].includes(grade)) return grade as ScienceBand;
  if (["6", "7", "8"].includes(grade)) return "MS";
  return null;
}

export function scienceBandLabel(band: ScienceBand): string {
  return SCIENCE_BANDS.find((b) => b.key === band)?.label ?? band;
}

/**
 * The NGSS strands, from the second part of a code ("4-PS3-2" is physical
 * science). Engineering design has middle-school expectations only here (the
 * K–2 and 3–5 bands aren't imported), so it counts toward content knowledge
 * as a whole but has no ladder of its own: LADDER_STRANDS are the strands with
 * expectations in every band.
 */
export const SCIENCE_STRANDS = [
  { key: "PS", label: "Physical science" },
  { key: "LS", label: "Life science" },
  { key: "ESS", label: "Earth and space science" },
  { key: "ETS", label: "Engineering design" },
] as const;

export type ScienceStrand = (typeof SCIENCE_STRANDS)[number]["key"];

export const LADDER_STRANDS = ["PS", "LS", "ESS"] as const satisfies readonly ScienceStrand[];

const STRAND_CODE = /^(?:K|[1-5]|MS)-(PS|LS|ESS|ETS)\d-\d+$/;

/** The strand an NGSS expectation code belongs to, or null for any other code. */
export function scienceStrandOf(code: string | null | undefined): ScienceStrand | null {
  const match = code ? STRAND_CODE.exec(code) : null;
  return match ? (match[1] as ScienceStrand) : null;
}

export function scienceStrandLabel(strand: ScienceStrand): string {
  return SCIENCE_STRANDS.find((s) => s.key === strand)?.label ?? strand;
}

/**
 * The ladder: the bands in NGSS order on the grade scale the other categories
 * use, so a ladder level is read and coloured against the grade equivalent the
 * same way (components/practice/masteryLevelColor.ts). Kindergarten runs 0 to
 * 1 and grade 5 runs 5 to 6; middle school is one NGSS band for grades 6–8, so
 * it spans 6 to 9.
 */
const BAND_SPAN: Record<ScienceBand, number> = { K: 1, "1": 1, "2": 1, "3": 1, "4": 1, "5": 1, MS: 3 };

/**
 * Months of school one expectation stands for: its band's grades of school
 * (ten months each) shared across the band's expectations. Middle school's
 * three grades over 59 expectations make each about half a month. The Pace
 * lens adds these up for the expectations a scholar learned (shared/paceLens.ts).
 */
export function monthsPerExpectation(band: ScienceBand, totals: BandTotals): number {
  const total = totals(band);
  return total > 0 ? (BAND_SPAN[band] * 10) / total : 0;
}

/** The top of the ladder: the end of grade 8. */
const LADDER_END = 9;

/** How many expectations a band holds, for one strand or for all of science. */
export type BandTotals = (band: ScienceBand) => number;

/**
 * How far up the ladder a count of shown expectations reaches. The school
 * doesn't teach science in NGSS order, so a scholar can show grade 4 ideas
 * before grade 2 ones: the count is what's shown in any order, placed where a
 * scholar who followed the order would be after that many. Kindergarten holds
 * 10, so 16 shown is 1 plus 6 of grade 1's 9, about 1.7. Each band weighs
 * what its expectations count, so a band of 15 moves the position less per
 * expectation than a band of 9.
 */
export function scienceLadderLevel(shown: number, totals: BandTotals): number {
  if (shown <= 0) return 0;
  let left = shown;
  let position = 0;
  for (const { key } of SCIENCE_BANDS) {
    const total = totals(key);
    const span = BAND_SPAN[key];
    // At or inside a band that holds expectations: stop here, so an empty band
    // after it (a catalogue missing a grade) can't add grades for free.
    if (total > 0 && left <= total) return position + (span * left) / total;
    left -= total;
    position += span;
  }
  return LADDER_END;
}

/**
 * How many expectations the NGSS order covers by a grade position, the inverse
 * of scienceLadderLevel: what a scholar at their grade equivalent would have
 * shown by now if they had followed the order.
 */
export function scienceShownAtLevel(level: number, totals: BandTotals): number {
  let count = 0;
  let position = 0;
  for (const { key } of SCIENCE_BANDS) {
    const span = BAND_SPAN[key];
    count += totals(key) * Math.min(1, Math.max(0, (level - position) / span));
    position += span;
  }
  return count;
}

/**
 * The bar for "shown": Bloom level 2 (Apply) on every expectation, met within
 * half a level, the same rounding the app uses for "met" elsewhere
 * (lib/bloomRigor.ts fourStop). The verb rule there would ask level 5 for most
 * NGSS expectations, because nearly all of them open with a practice verb
 * ("Develop a model…", "Construct an argument…"). A tutor chat rarely holds
 * that task; using an idea on a new case is what it can show.
 */
export const SCIENCE_BAR = 2;
export const SCIENCE_SHOWN_FROM = SCIENCE_BAR - 0.5;

/**
 * One expectation for one scholar:
 * - shown: a note puts them at the bar or above;
 * - wrong_idea: no note puts them at the bar, and a note records a wrong
 *   idea about it that a teacher hasn't marked addressed;
 * - seen: notes below the bar, or a wrong idea a teacher marked addressed;
 * - not_seen: no note at all. Most expectations simply haven't come up.
 */
export type ExpectationState = "shown" | "wrong_idea" | "seen" | "not_seen";

export function expectationState(evidence: {
  /** Highest level among its notes that aren't a wrong idea; null if none. */
  bestLevel: number | null;
  /** A wrong idea on record that a teacher hasn't marked addressed. */
  hasWrongIdea: boolean;
  /** A wrong idea a teacher marked addressed: the idea came up, so it counts as seen. */
  hasAddressedWrongIdea?: boolean;
}): ExpectationState {
  if (evidence.bestLevel !== null && evidence.bestLevel >= SCIENCE_SHOWN_FROM) return "shown";
  if (evidence.hasWrongIdea) return "wrong_idea";
  if (evidence.bestLevel !== null || evidence.hasAddressedWrongIdea) return "seen";
  return "not_seen";
}

/** The observer's evidence type for a note about a wrong idea. */
export const WRONG_IDEA_EVIDENCE = "misconception_signal";
