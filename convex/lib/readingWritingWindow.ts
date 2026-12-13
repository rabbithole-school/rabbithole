/**
 * The window the parent Reading & writing tab looks back over, shared by every
 * reader of that tab's evidence: the tab itself (`parents.childReadingWriting`),
 * the assistants' `get_scholar_reading_writing` (convex/readingWriting.ts) and
 * the daily phonics-practice summary (convex/mentava.ts). One function, so the
 * tab, the aide and the stored summary can't disagree about "this term".
 *
 * Same window as the Math page: the open reporting period, or the day the
 * scholar joined when that is later. With no open period, the last 120 days,
 * and no "since …" day on the page.
 */
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { currentReportingPeriod } from "../mathPortrait";
import { paceWindowStart } from "./practice/frontierGrade";
import { timeZoneForInstitution } from "./institutionTime";
import { dayKeyForTimezone } from "../../shared/institutionDay";

/** With no open reporting period, how far back the tab looks. */
export const READING_WRITING_FALLBACK_WINDOW_MS = 120 * 24 * 60 * 60 * 1000;

export type ReadingWritingWindow = {
  windowStartMs: number;
  /** YYYY-MM-DD in the school's zone when a term is open, else null. */
  windowStartsDay: string | null;
  timeZone: string;
};

export async function readingWritingWindow(
  db: QueryCtx["db"],
  scholar: Pick<Doc<"users">, "institutionId" | "_creationTime">,
  nowMs: number,
): Promise<ReadingWritingWindow> {
  const period = await currentReportingPeriod(db, scholar.institutionId, nowMs);
  const windowStartMs = period
    ? paceWindowStart(period.startsAt, scholar._creationTime)
    : nowMs - READING_WRITING_FALLBACK_WINDOW_MS;
  const timeZone = await timeZoneForInstitution({ db }, scholar.institutionId);
  return {
    windowStartMs,
    windowStartsDay: period ? dayKeyForTimezone(windowStartMs, timeZone) : null,
    timeZone,
  };
}
