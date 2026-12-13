/**
 * Pure display helpers for the reading and writing competency table
 * (`CompetencyTable.tsx`). Every level is the server's
 * (convex/competencyScores.ts → forScholar); these only decide the words.
 */

import type {
  CompetencyPiece,
  CompetencyPieceLink,
  CompetencyRow,
  CompetencySuggestion,
  NoDataReason,
} from "@/convex/competencyScores";
import { scholarPath, sessionPath } from "@/convex/lib/channels";
import { withInstitutionScope } from "@/lib/institutionLinks";
import { competencyRatingLabel, type Competency, type CompetencyRating } from "@/shared/competencyFrameworks";
import { halfGradeText, halfYearsFromGrade, type RatingSummary } from "@/shared/competencyLevels";
import { gradeWords } from "@/components/practice/masteryGradeLevel";
import { groupActivityAsk, scholarActivityAsk } from "@/components/aide/designActivitySeed";
import { gradeOrdinal, MONTH_NAMES } from "@/components/practice/parentMathDisplay";

export { halfGradeText, halfYearsFromGrade } from "@/shared/competencyLevels";

/** The table's title line, the same shape as the Math page's. */
export function competencyTitle(
  firstName: string,
  asOfMs: number,
  enrolledGradeRank: number | null,
  gradeEquivalent: number | null,
): string {
  if (enrolledGradeRank === null || gradeEquivalent === null) {
    return `${firstName}'s reading and writing`;
  }
  const month = MONTH_NAMES[new Date(asOfMs).getMonth()];
  return `${firstName}'s reading and writing vs. Common Core expectations for ${month} of ${gradeOrdinal(enrolledGradeRank)}`;
}

/** "Likely between 4 and 5", or "Likely 4½" when the range is one point. */
export function likelyRangeText(low: number | null, high: number | null): string | null {
  if (low === null || high === null) return null;
  if (halfGradeText(low) === halfGradeText(high)) return `Likely ${halfGradeText(low)}`;
  return `Likely between ${halfGradeText(low)} and ${halfGradeText(high)}`;
}

/** "a", "a and b", "a, b and c". */
export function andList(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const REASON_SENTENCE: Record<NoDataReason, string> = {
  none_yet: "Rabbithole doesn't collect evidence for this yet.",
  no_pieces: "They have fewer than two pieces of work that fit.",
  too_few_pieces: "They have fewer than two pieces of work that fit.",
  not_elicited: "None of their tasks asked for it.",
  not_scored: "Their work hasn't been scored yet.",
  too_few_parts: "Too few of its parts have a level yet.",
  not_rated: "No teacher has rated this yet.",
};

/** Why a competency has no level, in one plain sentence. Unknown reads as not scored yet. */
export function noDataReasonSentence(reason: NoDataReason | null): string {
  return REASON_SENTENCE[reason ?? "not_scored"];
}

/**
 * What a no-data row puts in the staff aide's composer: a request to design a
 * short activity that would produce the missing evidence. null for a
 * teacher-rated competency: a teacher rates it, so there is no evidence for
 * an activity to produce, and the row offers no aide.
 */
export function noDataAideSeed({
  fullName,
  enrolledGradeRank,
  label,
  evidence,
  notElicited,
  reason,
  suggestedFrom,
}: {
  fullName: string;
  enrolledGradeRank: number | null;
  label: string;
  /** Required so a teacher-rated competency can never get a seed by omission. */
  evidence: Competency["evidence"];
  notElicited: readonly string[];
  reason: NoDataReason | null;
  /**
   * A teacher-rated part the scorer suggests from Decibel meter takes. Pass it
   * only while the part is unrated and has no suggestion: the seed then asks
   * for a presenting activity instead.
   */
  suggestedFrom?: Competency["suggestedFrom"];
}): string | null {
  const who = enrolledGradeRank === null ? fullName : `${fullName} (${gradeWords(enrolledGradeRank)})`;
  if (evidence === "teacher") return suggestedFrom ? takesAideSeed([who], label) : null;
  if (reason === "not_rated") return null;
  const parts = [`${who} has no evidence yet for ${label.toLowerCase()}.`];
  if (notElicited.length > 0) parts.push(`Their work so far never asked for: ${andList(notElicited)}.`);
  parts.push(REASON_SENTENCE[reason ?? "not_scored"]);
  parts.push(scholarActivityAsk("it"));
  return parts.join(" ");
}

/**
 * What a part suggested from Decibel meter takes asks the aide for while it
 * has no suggestion: a short presenting activity practised on the meter.
 */
function takesAideSeed(who: readonly string[], label: string): string {
  const part = label.toLowerCase();
  if (who.length === 1) {
    return `${who[0]} has no Decibel meter takes yet that show ${part}, so Rabbithole can't suggest a rating. Help me design a short presenting activity they can practise on the Decibel meter (two filed takes are enough for a suggestion), and tell me which other scholars in the class it could cover.`;
  }
  return `These scholars have no Decibel meter takes yet that show ${part}: ${andList(who)}. Help me design one short presenting activity they can each practise on the Decibel meter, two filed takes each, so Rabbithole can suggest a rating.`;
}

/**
 * The suggestion an opened part shows. Unrated: the current one, with a button
 * to confirm it. Rated: the suggestion's points and takes still show, in a
 * quiet section; `differs` adds the "Suggested: {value}" line, and `offer`
 * (a newer suggestion that differs) the button to change to it. null: none.
 */
export function shownSuggestion(
  row: Pick<CompetencyRow, "rating" | "rated" | "suggestion">,
): { suggestion: CompetencySuggestion; rated: boolean; differs: boolean; offer: boolean } | null {
  const { suggestion } = row;
  if (!suggestion) return null;
  if (row.rating === null) return { suggestion, rated: false, differs: false, offer: true };
  const differs = suggestion.rating !== row.rating;
  return { suggestion, rated: true, differs, offer: differs && suggestion.at > (row.rated?.at ?? 0) };
}

/** "Suggested: In progress", the one wording for an unconfirmed suggestion in a cell. */
export function suggestedText(rating: CompetencyRating): string {
  return `Suggested: ${competencyRatingLabel(rating)}`;
}

/** A short date, "Nov 24". */
export function shortDate(at: number): string {
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// ── The pieces a level rests on ─────────────────────────────────────────────

/** What each kind of piece is, in the quiet text after its title. */
export const PIECE_KIND_LABEL: Record<CompetencyPiece["kind"], string> = {
  writing: "writing box",
  scan: "scan",
  submitted: "submitted text",
  answers: "answers to the tutor",
  decibel_take: "Decibel meter take",
};

/** One line of the "Based on N pieces" list. */
export interface PieceLine {
  key: string;
  title: string;
  kindLabel: string;
  /** "Nov 6", or null when the title already ends with that day. */
  dateText: string | null;
  link: CompetencyPieceLink | null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether a title already ends with the day `at` falls on ("… · Nov 23, 2026"). */
export function titleEndsWithDay(title: string, at: number): boolean {
  const d = new Date(at);
  const days = [
    d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
    d.toLocaleDateString("en-US", { month: "long", day: "numeric" }),
  ];
  const tail = title.trim().replace(/[.)\]]+$/, "");
  return days.some((day) =>
    new RegExp(`(^|[^\\p{L}])${escapeRegExp(day)}(,? ${d.getFullYear()})?$`, "u").test(tail),
  );
}

/**
 * The lines for a level's pieces: the title, what kind of piece it is, and the
 * day unless the title already names it. Lines that read exactly alike are one
 * piece shown twice and are shown once (a linked copy wins).
 */
export function pieceLines(
  /** A teacher's pieces carry a ref and a link; a family's carry neither (their lines never link). */
  pieces: readonly (Pick<CompetencyPiece, "kind" | "title" | "date"> & Partial<Pick<CompetencyPiece, "refId" | "link">>)[],
): PieceLine[] {
  const lines: PieceLine[] = [];
  const byText = new Map<string, PieceLine>();
  for (const [i, piece] of pieces.entries()) {
    const line: PieceLine = {
      key: `${piece.kind}-${piece.refId ?? i}`,
      title: piece.title,
      kindLabel: PIECE_KIND_LABEL[piece.kind],
      dateText: titleEndsWithDay(piece.title, piece.date) ? null : shortDate(piece.date),
      link: piece.link ?? null,
    };
    const text = `${line.title}\u0000${line.kindLabel}\u0000${line.dateText ?? ""}`;
    const seen = byText.get(text);
    if (seen) {
      if (!seen.link && line.link) seen.link = line.link;
      continue;
    }
    byText.set(text, line);
    lines.push(line);
  }
  return lines;
}

/**
 * Where a piece opens: the scholar's session as staff read it, or the scan's
 * scholar Portfolio (one item can't be deep-linked yet). null: plain text.
 */
export function pieceHref(
  link: CompetencyPieceLink | null,
  scholar: { scholarId: string; scholarSlug: string },
  inst?: string | null,
): string | null {
  if (!link) return null;
  if (link.type === "session") return sessionPath(link.sessionId, scholar.scholarId);
  return withInstitutionScope(scholarPath(scholar.scholarSlug, "portfolio"), inst);
}

/** The half-grade choices for "Change level": 0 … 9. "K½" names 0.5 so the two kindergarten choices differ. */
export const LEVEL_CHOICES: { value: number; label: string }[] = Array.from({ length: 19 }, (_, i) => {
  const value = i / 2;
  return { value, label: value === 0.5 ? "K½" : halfGradeText(value) };
});

// ── The class matrix (/teacher/reading-writing) ─────────────────────────────

/** One visible scholar's no-data cell in a matrix row. */
export interface ClassNoDataScholar {
  fullName: string;
  enrolledGradeRank: number | null;
  notElicited: readonly string[];
  reason: NoDataReason | null;
}

/**
 * What a matrix "No data" cell puts in the staff aide's composer. The row
 * decides the competency; `scholars` is every visible scholar with no data in
 * that row, in column order. One scholar reads exactly as the profile's seed;
 * several are named together and asked about in one activity. The reason is
 * stated only when they all share it.
 */
export function classNoDataAideSeed({
  label,
  evidence,
  scholars,
  suggestedFrom,
}: {
  label: string;
  /** null comes back for a teacher-rated competency, as with `noDataAideSeed`. */
  evidence: Competency["evidence"];
  scholars: readonly ClassNoDataScholar[];
  /** As on `noDataAideSeed`: `scholars` are then the ones with no rating and no suggestion. */
  suggestedFrom?: Competency["suggestedFrom"];
}): string | null {
  if (scholars.length === 0) return null;
  if (scholars.length === 1) {
    const [only] = scholars;
    return noDataAideSeed({ ...only, label, evidence, suggestedFrom });
  }
  if (evidence === "teacher") return suggestedFrom ? takesAideSeed(scholars.map((s) => s.fullName), label) : null;
  const parts = [
    `These scholars have no evidence yet for ${label.toLowerCase()}: ${andList(scholars.map((s) => s.fullName))}.`,
  ];
  const reasons = new Set(scholars.map((s) => REASON_SENTENCE[s.reason ?? "not_scored"]));
  if (reasons.size === 1) parts.push([...reasons][0]);
  parts.push(groupActivityAsk("it"));
  return parts.join(" ");
}

/** A matrix cell's compact shape, as `competencyScores.forScholars` returns it. */
export interface MatrixCellLike {
  status: "level" | "no_data" | "rated";
  level: number | null;
  noDataReason: NoDataReason | null;
  notElicited: readonly string[];
  /** A teacher-rated part's rating (absent or null: not rated). */
  rating?: CompetencyRating | null;
  /** A teacher-rated parent's counts (absent or null: not a teacher-rated parent). */
  ratingSummary?: RatingSummary | null;
  /** A teacher-rated part's current suggestion (absent or null: none). Shown only while unrated. */
  suggestedRating?: CompetencyRating | null;
}

/**
 * Whether a matrix cell of a part suggested from Decibel meter takes still
 * wants takes: unrated, with no suggestion. The aide is offered only then.
 */
export function cellWantsTakes(
  cell: Pick<MatrixCellLike, "rating" | "suggestedRating"> | undefined,
  competency: Pick<Competency, "suggestedFrom">,
): boolean {
  return competency.suggestedFrom !== undefined && (cell?.rating ?? null) === null && (cell?.suggestedRating ?? null) === null;
}

/** Whether a matrix cell shows a level. A missing cell (scholar not read yet) has none. */
export function cellHasLevel(cell: Pick<MatrixCellLike, "status" | "level"> | undefined): boolean {
  return cell?.status === "level" && cell.level !== null;
}

/**
 * Why a matrix cell has no level. A scholar missing from the read has no
 * stored rows, so it reads as never scored, or as `none_yet` for a competency
 * nothing measures yet.
 */
export function cellNoDataReason(
  cell: Pick<MatrixCellLike, "noDataReason"> | undefined,
  evidence: Competency["evidence"],
): NoDataReason {
  if (evidence === "teacher") return "not_rated";
  return cell?.noDataReason ?? (evidence === "none_yet" ? "none_yet" : "not_scored");
}

/** A request for the staff aide, and the one line under its button that says what it covers. */
export interface AideRequest {
  seed: string;
  caption: string | null;
}

/**
 * What a scored row asks the aide for: the rest of the grade the scholar is
 * working through (the whole grade of their level, so 4½ is partway through
 * grade 4 and 5 is the start of grade 5) and what that grade asks for, from
 * the competency's descriptors. null for a competency without descriptors (a
 * roll-up) and past the last grade they describe.
 */
export function nextLevelAideRequest({
  fullName,
  enrolledGradeRank,
  competency,
  level,
}: {
  fullName: string;
  enrolledGradeRank: number | null;
  competency: Pick<Competency, "label" | "descriptors">;
  /** The level the row shows (a teacher's override wins). */
  level: number;
}): AideRequest | null {
  const grade = Math.max(0, Math.floor(level));
  const descriptor = competency.descriptors?.[grade];
  if (!descriptor) return null;
  const who = enrolledGradeRank === null ? fullName : `${fullName} (${gradeWords(enrolledGradeRank)})`;
  const seed = [
    `${who} is at level ${halfGradeText(level)} in ${competency.label.toLowerCase()}.`,
    `What ${gradeWords(grade)} asks for: ${descriptor}`,
    scholarActivityAsk("it"),
  ].join(" ");
  return { seed, caption: `For the rest of ${gradeWords(grade)}.` };
}

/** One scholar in view, as a matrix cell's aide request reads them. */
export interface AideRequestScholar {
  fullName: string;
  enrolledGradeRank: number | null;
  cell: MatrixCellLike | undefined;
}

/**
 * What a matrix cell's "Design an activity with the aide" asks for, or null
 * when it offers none:
 * - a level: the rest of the grade the scholar is working through
 *   (`nextLevelAideRequest`);
 * - no data: every scholar in view with no data in the row, together
 *   (`classNoDataAideSeed`);
 * - a part suggested from Decibel meter takes that still wants takes: those
 *   in view who want them, for a presenting activity. Other teacher-rated
 *   parts are a teacher's call.
 */
export function cellAideRequest({
  competency,
  scholar,
  level,
  inView,
}: {
  competency: Competency;
  scholar: AideRequestScholar;
  /** The level the selected cell shows (a teacher's override wins), or null with none. */
  level: number | null;
  /** Every scholar in view, in column order, the selected one included. */
  inView: readonly AideRequestScholar[];
}): AideRequest | null {
  if (competency.evidence !== "teacher" && level !== null && cellHasLevel(scholar.cell)) {
    return nextLevelAideRequest({ ...scholar, competency, level });
  }
  const wants =
    competency.evidence === "teacher"
      ? (s: AideRequestScholar) => cellWantsTakes(s.cell, competency)
      : (s: AideRequestScholar) => !cellHasLevel(s.cell);
  if (!wants(scholar)) return null;
  const seed = classNoDataAideSeed({
    label: competency.label,
    evidence: competency.evidence,
    suggestedFrom: competency.suggestedFrom,
    scholars: inView.filter(wants).map((s) => ({
      fullName: s.fullName,
      enrolledGradeRank: s.enrolledGradeRank,
      notElicited: s.cell?.notElicited ?? [],
      reason: cellNoDataReason(s.cell, competency.evidence),
    })),
  });
  return seed === null ? null : { seed, caption: null };
}

/**
 * The other visible scholars with no data in the selected cell's row, in
 * column order, as "Also no data for this in view: A, B and C". Null when the
 * selected scholar is the only one.
 */
export function alsoNoDataText(
  scholars: readonly { id: string; name: string; hasLevel: boolean }[],
  selectedId: string,
): string | null {
  const names = scholars.filter((s) => s.id !== selectedId && !s.hasLevel).map((s) => s.name);
  if (names.length === 0) return null;
  return `Also no data for this in view: ${andList(names)}.`;
}

/**
 * A matrix cell's accessible name: "Kai Kahale, Conventions: 3, ½ year behind.
 * Show details." or "…: no data. Show details." The distance is left out when
 * there is no grade equivalent to measure from.
 */
export function matrixCellLabel({
  scholarName,
  competencyLabel,
  level,
  gradeEquivalent,
}: {
  scholarName: string;
  competencyLabel: string;
  level: number | null;
  gradeEquivalent: number | null;
}): string {
  const who = `${scholarName}, ${competencyLabel}`;
  if (level === null) return `${who}: no data. Show details.`;
  const distance = gradeEquivalent === null ? "" : `, ${halfYearsFromGrade(level, gradeEquivalent).text.toLowerCase()}`;
  return `${who}: ${halfGradeText(level)}${distance}. Show details.`;
}

// ── Teacher ratings (reading fluency's and oral communication's parts) ──────

/** "Not rated", the one wording for an unrated teacher-rated competency. */
export const NOT_RATED = "Not rated";

/** A teacher-rated parent in the profile: "2 of 4 proficient", or "Not rated" with no part rated. */
export function ratingSummaryText(summary: RatingSummary | null | undefined): string {
  if (!summary || summary.rated === 0) return NOT_RATED;
  return `${summary.proficient} of ${summary.total} proficient`;
}

/** A teacher-rated parent in a matrix cell: "2/4" proficient, or null with no part rated. */
export function ratingSummaryShort(summary: RatingSummary | null | undefined): string | null {
  if (!summary || summary.rated === 0) return null;
  return `${summary.proficient}/${summary.total}`;
}

/** A tooltip for the summary: "3 of 4 rated, 2 proficient". */
export function ratingSummaryTitle(summary: RatingSummary | null | undefined): string {
  if (!summary || summary.rated === 0) return NOT_RATED;
  return `${summary.rated} of ${summary.total} rated, ${summary.proficient} proficient`;
}

/**
 * A teacher-rated matrix cell's accessible name: "Kai Kahale, Accuracy:
 * proficient. Show details.", "…: not rated. Show details.", or for the
 * parent "Kai Kahale, Reading fluency: 2 of 4 proficient. Show details."
 */
export function ratingCellLabel({
  scholarName,
  competencyLabel,
  rating,
  summary,
}: {
  scholarName: string;
  competencyLabel: string;
  rating: CompetencyRating | null;
  /** Set for the parent; then `rating` is ignored. */
  summary?: RatingSummary | null;
}): string {
  const who = `${scholarName}, ${competencyLabel}`;
  if (summary !== undefined && summary !== null) {
    return `${who}: ${ratingSummaryText(summary).toLowerCase()}. Show details.`;
  }
  const words = rating === null ? NOT_RATED : competencyRatingLabel(rating);
  return `${who}: ${words.toLowerCase()}. Show details.`;
}

/** An unrated part's cell with a suggestion: "Kai Kahale, Clarity and organization: not rated, suggested in progress. Show details." */
export function suggestedCellLabel({
  scholarName,
  competencyLabel,
  rating,
}: {
  scholarName: string;
  competencyLabel: string;
  rating: CompetencyRating;
}): string {
  return `${scholarName}, ${competencyLabel}: not rated, suggested ${competencyRatingLabel(rating).toLowerCase()}. Show details.`;
}

/** "Rated by Avery Stone on Nov 24", or "Rated on Nov 24" when the read has no name. */
export function ratedByText(rated: { byName: string | null; at: number }): string {
  return rated.byName ? `Rated by ${rated.byName} on ${shortDate(rated.at)}` : `Rated on ${shortDate(rated.at)}`;
}

/** A scholar's scores count as stale this long after their last pass. */
export const MATRIX_STALE_MS = 7 * 24 * 60 * 60 * 1000;
/** "Update scores" schedules at most this many scholars per click. */
export const MATRIX_SCORE_BATCH = 12;
/** A column shows "Scoring…" at most this long after its request. */
export const MATRIX_SCORING_TIMEOUT_MS = 5 * 60 * 1000;

/** What the matrix knows about a scholar's last pass. */
export interface ScoredScholar {
  scholarId: string;
  lastScoredAt: number | null;
  /** Some rows came from an older version of the framework's ladders. */
  outdated?: boolean;
}

/**
 * Every scholar "Update scores" should score: never scored, last scored more
 * than a week before `nowMs`, or scored on older ladders, oldest first.
 * Uncapped, so the page can say how many a click leaves for the next one.
 */
export function scholarsNeedingScore<T extends ScoredScholar>(scholars: readonly T[], nowMs: number): T[] {
  return scholars
    .filter((s) => s.lastScoredAt === null || s.outdated || nowMs - s.lastScoredAt > MATRIX_STALE_MS)
    .sort((a, b) => (a.lastScoredAt ?? -Infinity) - (b.lastScoredAt ?? -Infinity));
}

/** The scholars one click scores: the oldest MATRIX_SCORE_BATCH that need it. */
export function scholarsToScore<T extends ScoredScholar>(scholars: readonly T[], nowMs: number): T[] {
  return scholarsNeedingScore(scholars, nowMs).slice(0, MATRIX_SCORE_BATCH);
}

/**
 * The inline confirm line. "Score 9 scholars? This takes a few minutes.", or
 * when the batch cap leaves some out, "Score 12 of 13 scholars? The rest need
 * another click. This takes a few minutes."
 */
export function scoreConfirmText(count: number, needing = count): string {
  if (needing <= count) {
    return `Score ${count} ${count === 1 ? "scholar" : "scholars"}? This takes a few minutes.`;
  }
  return `Score ${count} of ${needing} scholars? The rest need another click. This takes a few minutes.`;
}

/**
 * The scoring button's label: "Score N more" once a click this visit has run
 * and scholars with missing or stale scores remain, else "Update scores".
 */
export function scoreButtonLabel(remaining: number, afterRun: boolean): string {
  return afterRun && remaining > 0 ? `Score ${remaining} more` : "Update scores";
}

/** A column's scoring request: when it was made, and the pass it was made against. */
export interface ScoringRequest {
  at: number;
  baseline: number | null;
}

/**
 * Whether a column still shows "Scoring…": requested, no pass newer than the
 * one it was requested against has landed, and the request (by the client's
 * own clock) is under MATRIX_SCORING_TIMEOUT_MS old. Compares server stamps
 * only with server stamps, so a skewed client clock can't end it early.
 */
export function isScoringPending(
  request: ScoringRequest | undefined,
  lastScoredAt: number | null,
  nowMs: number,
): boolean {
  if (request === undefined) return false;
  if (lastScoredAt !== null && lastScoredAt > (request.baseline ?? -Infinity)) return false;
  return nowMs - request.at < MATRIX_SCORING_TIMEOUT_MS;
}

/**
 * The family page's closing line on teacher-rated areas, naming the ones it
 * shows: " Reading fluency and oral communication are rated by their
 * teacher." Empty with none.
 */
export function ratedByTeacherLine(areas: readonly { label: string; status: string }[]): string {
  const labels = areas
    .filter((a) => a.status === "rated")
    .map((a, i) => (i === 0 ? a.label : a.label.charAt(0).toLowerCase() + a.label.slice(1)));
  if (labels.length === 0) return "";
  return ` ${andList(labels)} ${labels.length === 1 ? "is" : "are"} rated by their teacher.`;
}
