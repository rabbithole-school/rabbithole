/**
 * The school-month clock pace is measured on (the Skills pages' Pace lens and
 * the math portrait's term pace): months of school counted in CLASS DAYS, so
 * a window that spans winter break doesn't read as a slump for everyone
 * (Andy, 2026-12-10, pace decision board: "class days").
 *
 * A class day is a weekday no school closure covers (`shared/schoolClosures.ts`;
 * a staff-only day is no class for scholars either) and, at a school that keeps
 * terms, that falls inside one: summer and the gaps between terms are no school
 * (Andy, 2026-12-11), passed in as closures (`closuresOutsideTerms`). A school
 * month is the weekdays in an average calendar month, so a window with no
 * closures in it reads exactly as the calendar clock pace used before: only
 * breaks, holidays and the time between terms drop out.
 *
 * Day keys are institution-local "YYYY-MM-DD" strings (shared/institutionDay.ts).
 */

import { isClosedDay, type SchoolClosure } from "./schoolClosures";
import { shiftDayKey, weekdayForDayKey } from "./institutionDay";

/** The weekdays in an average month (30.44 days × 5/7). */
export const CLASS_DAYS_PER_SCHOOL_MONTH = (30.44 * 5) / 7;

/** The class days in "the last school month": one school month, rounded up. */
export const CLASS_DAYS_IN_LAST_SCHOOL_MONTH = Math.ceil(CLASS_DAYS_PER_SCHOOL_MONTH);

/** Walking back further than this finds nothing useful (a school closed all year). */
const MAX_WALK_DAYS = 400;

/** A term's first and last day, both included. */
export type TermDays = { startDayKey: string; endDayKey: string };

const OUTSIDE_TERMS: Pick<SchoolClosure, "label" | "kind"> = { label: "Outside every term", kind: "holiday" };
const EARLIEST_DAY_KEY = "0000-01-01";
const LATEST_DAY_KEY = "9999-12-31";

/**
 * The days no term covers, as closures: everything before the first term,
 * each gap between terms, and everything after the last. A school with no
 * terms gets none, so its class days stay weekdays minus closures.
 */
export function closuresOutsideTerms(terms: readonly TermDays[]): SchoolClosure[] {
  const sorted = terms
    .filter((term) => term.startDayKey <= term.endDayKey)
    .sort((a, b) => a.startDayKey.localeCompare(b.startDayKey));
  // Overlapping or back-to-back terms make one stretch of school.
  const stretches: TermDays[] = [];
  for (const term of sorted) {
    const last = stretches[stretches.length - 1];
    if (last && term.startDayKey <= shiftDayKey(last.endDayKey, 1)) {
      if (term.endDayKey > last.endDayKey) last.endDayKey = term.endDayKey;
    } else {
      stretches.push({ ...term });
    }
  }
  if (stretches.length === 0) return [];
  const closures: SchoolClosure[] = [
    { ...OUTSIDE_TERMS, startDayKey: EARLIEST_DAY_KEY, endDayKey: shiftDayKey(stretches[0].startDayKey, -1) },
  ];
  for (let i = 1; i < stretches.length; i++) {
    closures.push({
      ...OUTSIDE_TERMS,
      startDayKey: shiftDayKey(stretches[i - 1].endDayKey, 1),
      endDayKey: shiftDayKey(stretches[i].startDayKey, -1),
    });
  }
  closures.push({
    ...OUTSIDE_TERMS,
    startDayKey: shiftDayKey(stretches[stretches.length - 1].endDayKey, 1),
    endDayKey: LATEST_DAY_KEY,
  });
  return closures;
}

export function isClassDay(dayKey: string, closures: readonly SchoolClosure[]): boolean {
  const weekday = weekdayForDayKey(dayKey);
  if (weekday === 0 || weekday === 6) return false;
  return isClosedDay(dayKey, closures) === null;
}

/** Class days from `startDayKey` to `endDayKey`, both included; 0 when start is after end. */
export function classDaysBetween(
  startDayKey: string,
  endDayKey: string,
  closures: readonly SchoolClosure[],
): number {
  let count = 0;
  let day = startDayKey;
  for (let i = 0; day <= endDayKey && i < MAX_WALK_DAYS * 2; i++) {
    if (isClassDay(day, closures)) count++;
    day = shiftDayKey(day, 1);
  }
  return count;
}

/** School months from `startDayKey` to `endDayKey`, both included. */
export function schoolMonthsBetween(
  startDayKey: string,
  endDayKey: string,
  closures: readonly SchoolClosure[],
): number {
  return classDaysBetween(startDayKey, endDayKey, closures) / CLASS_DAYS_PER_SCHOOL_MONTH;
}

/**
 * The first day of the last `classDays` class days ending on `endDayKey`
 * (included when it is a class day). A break inside the window pushes its start
 * further back, so the window always holds a school month of class. Returns
 * null when the calendar doesn't hold that many class days in reach.
 */
export function classDaysWindowStart(
  endDayKey: string,
  closures: readonly SchoolClosure[],
  classDays = CLASS_DAYS_IN_LAST_SCHOOL_MONTH,
): string | null {
  let found = 0;
  let day = endDayKey;
  for (let i = 0; i < MAX_WALK_DAYS; i++) {
    if (isClassDay(day, closures)) {
      found++;
      if (found === classDays) return day;
    }
    day = shiftDayKey(day, -1);
  }
  return null;
}
