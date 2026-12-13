/**
 * Words for the teacher Science page (/teacher/science): a content knowledge
 * cell's title, the panel's summary line and section headings, each note's
 * detail line, and the requests the gap panels put in the aide's composer.
 * Pure, so they're tested on their own.
 */

import { bloomLabel } from "@/lib/bloom";
import { andList } from "@/components/competency/competencyDisplay";
import { groupActivityAsk, scholarActivityAsk, seedList } from "@/components/aide/designActivitySeed";
import {
  SCIENCE_BANDS,
  scienceBandForGrade,
  type ExpectationState,
  type ScienceBand,
} from "@/shared/scienceStanding";

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * A content knowledge cell's hover title and accessible name: the level, the
 * count behind it, and what the NGSS order would cover by their grade
 * equivalent, so a teacher can see how the level was reached.
 */
export function ladderCellTitle(cell: {
  scholarName: string;
  /** "Content knowledge and understanding" or a strand's name. */
  label: string;
  shown: number;
  total: number;
  /** The level as the cell prints it ("1½"); null when nothing is shown. */
  levelText: string | null;
  /** Their grade equivalent as printed ("4½"); null without a grade on file. */
  gradeEquivalentText: string | null;
  /** How many the NGSS order covers by their grade equivalent; null without a grade on file. */
  paceShown: number | null;
  wrongIdea: number;
}): string {
  const head = `${cell.scholarName} · ${cell.label}`;
  const wrong = cell.wrongIdea > 0 ? ` ${plural(cell.wrongIdea, "wrong idea", "wrong ideas")} on record.` : "";
  if (cell.levelText === null || cell.shown <= 0) return `${head}: none of ${cell.total} shown yet.${wrong}`;
  const parts = [`${head}: level ${cell.levelText}, from ${cell.shown} of ${cell.total} shown in any order.`];
  if (cell.paceShown !== null && cell.gradeEquivalentText !== null) {
    const pace = cell.paceShown >= cell.total ? `all ${cell.total}` : `about ${Math.round(cell.paceShown)}`;
    parts.push(`The NGSS order covers ${pace} by their grade equivalent (${cell.gradeEquivalentText}).`);
  }
  return parts.join(" ") + wrong;
}

/** An expectation an aide request names. */
export interface GapExpectation {
  code: string;
  description: string;
}

function gapLines(gaps: readonly GapExpectation[]): string {
  return seedList(gaps.map((g) => ({ line: `${g.code}: ${g.description}`, short: g.code })));
}

/**
 * What a scholar's panel puts in the staff aide's composer: the expectations
 * in one strand they haven't shown yet, and a request for an activity that
 * would let them show some. null with nothing to ask about.
 */
export function scholarGapsAideSeed({
  scholarName,
  gradeText,
  strandLabel,
  bandText,
  gaps,
}: {
  scholarName: string;
  /** "grade 3", or null without a grade on file. */
  gradeText: string | null;
  /** "physical science", or null for all of science. */
  strandLabel: string | null;
  /** The band the gaps come from: "grade 3", "middle school". */
  bandText: string;
  gaps: readonly GapExpectation[];
}): string | null {
  if (gaps.length === 0) return null;
  const who = gradeText ? `${scholarName} (${gradeText})` : scholarName;
  const what = strandLabel ? `${bandText} ${strandLabel}` : `${bandText} science`;
  return [
    `${who} hasn't shown these ${what} expectations yet:`,
    gapLines(gaps),
    scholarActivityAsk("some of these"),
  ].join("\n");
}

/**
 * What a strand's group panel puts in the staff aide's composer: the
 * expectations nobody in the group has shown, and a request for one activity
 * that covers several. null with nothing to ask about.
 */
export function groupGapsAideSeed({
  scholarNames,
  strandLabel,
  bandsText,
  gaps,
}: {
  scholarNames: readonly string[];
  strandLabel: string;
  /** The bands the list covers: "grades 3–5". */
  bandsText: string;
  gaps: readonly GapExpectation[];
}): string | null {
  if (gaps.length === 0 || scholarNames.length === 0) return null;
  // A class's worth of names still reads as a list; past that the count says it.
  const group =
    scholarNames.length <= 20 ? `this group (${andList(scholarNames)})` : `this group of ${scholarNames.length} scholars`;
  return [
    `Nobody in ${group} has shown these ${bandsText} ${strandLabel} expectations yet:`,
    gapLines(gaps),
    groupActivityAsk("several of them"),
  ].join("\n");
}

const BAND_ORDER: readonly ScienceBand[] = SCIENCE_BANDS.map((b) => b.key);

/**
 * Which band a scholar's gap request draws from: their own grade's band, or
 * the next band up once they've shown all of it. Without a grade on file, the
 * lowest band with something left. null when every band is shown.
 */
export function scholarGapBand<T extends { band: ScienceBand; state: ExpectationState }>(
  gradeLevel: string | null | undefined,
  expectations: readonly T[],
): { band: ScienceBand; gaps: T[] } | null {
  const own = scienceBandForGrade(gradeLevel);
  const from = own === null ? 0 : BAND_ORDER.indexOf(own);
  for (const band of BAND_ORDER.slice(from)) {
    const gaps = expectations.filter((e) => e.band === band && e.state !== "shown");
    if (gaps.length > 0) return { band, gaps };
  }
  return null;
}

/**
 * The bands a group's gap list covers: from the youngest scholar's band to the
 * oldest's. Every band when nobody has a grade on file.
 */
export function groupBandSpan(gradeLevels: readonly (string | null | undefined)[]): ScienceBand[] {
  const ranks = gradeLevels
    .map((g) => scienceBandForGrade(g))
    .filter((b): b is ScienceBand => b !== null)
    .map((b) => BAND_ORDER.indexOf(b));
  if (ranks.length === 0) return [...BAND_ORDER];
  return BAND_ORDER.slice(Math.min(...ranks), Math.max(...ranks) + 1);
}

function bandWords(band: ScienceBand): string {
  if (band === "K") return "kindergarten";
  if (band === "MS") return "middle school";
  return `grade ${band}`;
}

/** A run of bands in words: "grade 3", "grades 3–5", "kindergarten to grade 2", "grade 5 and middle school". */
export function bandSpanText(bands: readonly ScienceBand[]): string {
  if (bands.length === 0) return "";
  const first = bands[0]!;
  const last = bands[bands.length - 1]!;
  if (bands.length === 1) return bandWords(first);
  if (last === "MS") {
    const rest = bands.slice(0, -1);
    return `${bandSpanText(rest)} and middle school`;
  }
  if (first === "K") return `kindergarten to grade ${last}`;
  return `grades ${first}–${last}`;
}

/** The panel's one-line summary of a band. */
export function bandSummary(counts: Record<ExpectationState, number>): string {
  const total = counts.shown + counts.wrong_idea + counts.seen + counts.not_seen;
  const parts = [`${counts.shown} of ${total} shown`];
  if (counts.wrong_idea > 0) parts.push(plural(counts.wrong_idea, "wrong idea", "wrong ideas"));
  if (counts.seen > 0) parts.push(`${counts.seen} seen below the bar`);
  return parts.join(" · ");
}

/** Section headings in the panel, in the order they appear. */
export const STATE_SECTIONS: { state: ExpectationState; heading: string }[] = [
  { state: "shown", heading: "Shown" },
  { state: "wrong_idea", heading: "Wrong idea on record" },
  { state: "seen", heading: "Seen, below the bar" },
  { state: "not_seen", heading: "Not seen yet" },
];

/** A note's detail line: its Bloom level, or that it records a wrong idea, and when. */
export function noteDetail(
  note: { masteryLevel: number; isWrongIdea: boolean; isAddressed?: boolean; observedAt: number },
  now = Date.now(),
): string {
  const level = note.isWrongIdea
    ? note.isAddressed
      ? "Wrong idea, addressed"
      : "Wrong idea"
    : `${bloomLabel(note.masteryLevel)} (${note.masteryLevel.toFixed(1)})`;
  return `${level} · ${shortDate(note.observedAt, now)}`;
}

function shortDate(ms: number, now: number): string {
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}
