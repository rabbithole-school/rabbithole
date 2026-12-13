/**
 * Display helpers for the parent Reading & writing page
 * (`ParentReadingWriting.tsx`). Every word and sample comes from the server
 * (`parents.childReadingWriting`); these only decide how to show it.
 */

import type { ParentCompetencyArea } from "@/convex/competencyScores";
import {
  formatDayKeyShort,
  gradeOrdinal,
  MONTH_NAMES,
  type HomeCardText,
} from "@/components/practice/parentMathDisplay";
import { halfYearsFromGrade } from "@/shared/competencyLevels";

/** "{Name}'s reading & writing · this term, since Aug 11", or just
 *  "{Name}'s reading & writing" with no term. */
export function readingContextLine(firstName: string, windowStartsDay: string | null | undefined): string {
  const head = `${firstName}'s reading & writing`;
  if (windowStartsDay == null) return head;
  return `${head} · this term, since ${formatDayKeyShort(windowStartsDay)}`;
}

/** "since Oct 13", from the server's YYYY-MM-DD. */
export function sinceDayText(sinceDay: string): string {
  return `since ${formatDayKeyShort(sinceDay)}`;
}

/** How many new words are neither featured nor shown as chips; never below 0. */
export function remainingWordCount(count: number, featuredShown: number, moreShown: number): number {
  return Math.max(0, count - featuredShown - moreShown);
}

/** Whether any featured word was dictated, which is when the page explains
 *  that software wrote it down. */
export function hasSpokenFeatured(featured: readonly { spoken: boolean }[]): boolean {
  return featured.some((f) => f.spoken);
}

/** The part-of-picture note's body on this page, for one child by first name. */
export function readingNoteBody(firstName: string): string {
  return `It shows what ${firstName} writes in Rabbithole, and leaves out paper work and reading. For the whole picture, `;
}

/** The part-of-picture note's body once the levels table is showing: it says
 *  where the levels come from instead of what the page leaves out. */
export function readingNoteBodyWithLevels(firstName: string): string {
  return `The levels come from ${firstName}'s longer writing in Rabbithole, paper work teachers have scanned in, and ${firstName}'s answers to the tutor's questions. A lot of school still happens out loud and on paper that isn't scanned. For the whole picture, `;
}

/** The note's body for this page: the levels wording when the table shows. */
export function readingNoteBodyFor(firstName: string, levelsShowing: boolean): string {
  return levelsShowing ? readingNoteBodyWithLevels(firstName) : readingNoteBody(firstName);
}

/** The quiet line under the levels footnote for a child who dictates, or null
 *  when the child types or Writing has no level. */
export function dictationLine(
  firstName: string,
  dictates: boolean,
  areas: readonly { key: string; status: string; level?: number }[],
): string | null {
  const writingHasLevel = areas.some((a) => a.key === "writing" && a.status === "level" && a.level !== undefined);
  if (!dictates || !writingHasLevel) return null;
  return `${firstName} writes by voice, so the writing level reflects what ${firstName} says. Spelling and punctuation are judged only from handwriting.`;
}

/** The phonics card's levels line: "2 levels finished this term", or over the
 *  page's fallback window ("in the last four months") with no open term. */
export function phonicsLevelsLine(levelsCompleted: number, windowStartsDay: string | null | undefined): string {
  const levels = `${levelsCompleted} ${levelsCompleted === 1 ? "level" : "levels"} finished`;
  return windowStartsDay == null ? `${levels} in the last four months` : `${levels} this term`;
}

/** The phonics card's practice line: "Practiced on 9 days in the last four weeks". */
export function phonicsDaysLine(practiceDays: number): string {
  return `Practiced on ${practiceDays} ${practiceDays === 1 ? "day" : "days"} in the last four weeks`;
}

/** "Based on 3 pieces of work", over the lines the detail lists. */
export function piecesOfWorkLine(count: number): string {
  return `Based on ${count} ${count === 1 ? "piece" : "pieces"} of work`;
}

/** What a graded row opens to: what the child does well, is working on, and the pieces behind it. */
export interface CompetencyDetailInput {
  strengths: readonly string[];
  workingOn: readonly string[];
  pieces: readonly unknown[];
}

/**
 * Whether a graded row opens: it has a level and something to show under it
 * (its own detail, or Writing's traits). A row without a level never opens.
 */
export function competencyRowOpens(
  row: CompetencyDetailInput & { status: string; level?: number; traits?: readonly unknown[] },
): boolean {
  if (row.status !== "level" || row.level === undefined) return false;
  if (row.traits !== undefined) return row.traits.length > 0;
  return row.strengths.length > 0 || row.workingOn.length > 0 || row.pieces.length > 0;
}

// ── The roll-up line under the levels table ─────────────────────────────────

/** A graded area with a level, as the roll-up counts it. */
type LeveledArea = Extract<ParentCompetencyArea, { status: "level" | "not_enough" }> & { level: number };

function leveledAreas(areas: readonly ParentCompetencyArea[]): LeveledArea[] {
  return areas.filter(
    (a): a is LeveledArea => a.status === "level" && a.level !== undefined,
  );
}

/** True when a level is at or above the grade equivalent, by the same rounding
 *  that prints "On grade" or "½ year ahead" in the table. */
export function meetsGrade(level: number, gradeEquivalent: number): boolean {
  const distance = halfYearsFromGrade(level, gradeEquivalent);
  return distance.ahead || distance.text === "On grade";
}

/**
 * What the roll-up counts. Only top-level areas with a level count (Reading
 * comprehension, Writing, Critical thinking); teacher-rated areas never do.
 * `graded` is every top-level graded area, with a level or not.
 */
export function readingRollupCounts(
  areas: readonly ParentCompetencyArea[],
  gradeEquivalent: number,
): { met: number; counted: number; graded: number } {
  const leveled = leveledAreas(areas);
  return {
    met: leveled.filter((a) => meetsGrade(a.level, gradeEquivalent)).length,
    counted: leveled.length,
    graded: areas.filter((a) => a.status !== "rated").length,
  };
}

/** "in all 3 areas", "in 1 of the 2 areas with enough work so far", … */
function areasPhrase(met: number, counted: number, graded: number): string {
  const base =
    counted === 2
      ? met === 2
        ? "both areas"
        : met === 1
          ? "1 of the 2 areas"
          : "neither area"
      : met === counted
        ? `all ${counted} areas`
        : met === 0
          ? `none of the ${counted} areas`
          : `${met} of ${counted} areas`;
  return `in ${base}${counted < graded ? " with enough work so far" : ""}`;
}

/**
 * The line under the levels table, or null with no enrolled grade to compare
 * against. With two or more areas leveled it counts how many meet the grade
 * equivalent for this month: `lead` + `status` (the part the page bolds,
 * green when every counted area meets) + ".". With fewer it says there isn't
 * enough to compare: `lead` + a link reading `linkText` + `tail`. `text` is
 * the whole line. A snapshot only: no trend words.
 */
export type ReadingRollupLine =
  | { kind: "count"; lead: string; status: string; allMet: boolean; text: string }
  | { kind: "thin"; lead: string; linkText: string; tail: string; text: string };

export function readingRollupLine(
  firstName: string,
  asOfMs: number,
  enrolledGradeRank: number | null,
  gradeEquivalent: number | null,
  areas: readonly ParentCompetencyArea[],
): ReadingRollupLine | null {
  if (enrolledGradeRank === null || gradeEquivalent === null) return null;
  const month = MONTH_NAMES[new Date(asOfMs).getMonth()];
  const { met, counted, graded } = readingRollupCounts(areas, gradeEquivalent);
  if (counted < 2) {
    const lead = `As of ${month}, not enough work in Rabbithole to compare. ${firstName}'s `;
    const tail = " have the whole picture.";
    return { kind: "thin", lead, linkText: "teachers", tail, text: `${lead}teachers${tail}` };
  }
  const lead = `As of ${month}, ${firstName}'s work meets or exceeds ${gradeOrdinal(enrolledGradeRank)} expectations`;
  const status = areasPhrase(met, counted, graded);
  return { kind: "count", lead, status, allMet: met === counted, text: `${lead} ${status}.` };
}

/** The earliest piece of work any leveled area or trait rests on, in ms, or null. */
export function levelsStartAt(areas: readonly ParentCompetencyArea[]): number | null {
  const dates: number[] = [];
  for (const a of areas) {
    if (a.status === "rated") continue;
    for (const row of [a, ...(a.traits ?? [])]) {
      if (row.status === "level") dates.push(...row.pieces.map((p) => p.date));
    }
  }
  return dates.length > 0 ? Math.min(...dates) : null;
}

/** The quiet sentence on what the levels are: a snapshot since the earliest
 *  piece ("since Nov 3"), or "since November" when no piece carries a date. */
export function levelsSnapshotLine(firstName: string, startAt: number | null): string {
  const since =
    startAt === null ? "November" : new Date(startAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `Levels are a snapshot of ${firstName}'s work since ${since}; how they change over the year will show here once there are a few months of work.`;
}

/**
 * The Home Reading & writing card, counted as the page's roll-up line counts
 * (`readingRollupCounts`): how many areas meet this month's grade
 * expectations as the headline, a green dot only when every counted area
 * does, and "As of {Month}" under it. With fewer than two areas leveled, or
 * no enrolled grade, it says there isn't enough work yet.
 */
export function readingHomeCard(
  firstName: string,
  asOfMs: number,
  enrolledGradeRank: number | null,
  gradeEquivalent: number | null,
  areas: readonly ParentCompetencyArea[],
): HomeCardText {
  const counts = enrolledGradeRank !== null && gradeEquivalent !== null ? readingRollupCounts(areas, gradeEquivalent) : null;
  if (counts === null || enrolledGradeRank === null || counts.counted < 2) {
    return {
      headline: "Not enough work yet",
      headlineNote: null,
      dot: null,
      sub: `${firstName}'s teachers have the whole picture.`,
    };
  }
  const { met, counted, graded } = counts;
  const headline =
    counted === 2
      ? met === 2
        ? "Both areas"
        : met === 1
          ? "1 of 2 areas"
          : "Neither area"
      : met === counted
        ? `All ${counted} areas`
        : met === 0
          ? `None of the ${counted} areas`
          : `${met} of ${counted} areas`;
  const verb = counted === 2 && met === 0 ? "meets or exceeds" : "meet or exceed";
  const month = MONTH_NAMES[new Date(asOfMs).getMonth()];
  const parts = [`As of ${month}`];
  if (counted < graded) parts.push("counting areas with enough work so far");
  if (met < counted) parts.push("each area's level is on the full page");
  return {
    headline,
    headlineNote: null,
    dot: { text: `${verb} ${gradeOrdinal(enrolledGradeRank)} expectations`, atOrAboveGrade: met === counted },
    sub: parts.join(" · "),
  };
}
