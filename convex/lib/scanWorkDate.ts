// The day a scanned page says its work was done (portfolioItems.workDate).
//
// Paper often reaches the scanner days or weeks after a child did it: a stack
// of September sheets fed through the printer in December. Dating that work by
// its arrival files September's slips as December's and fills a day the child
// was absent. The intake read copies the date written on the page; this module
// turns it into the stored value, and gives every reader one answer to "when
// was this work done".
//
// Pure, so the year and range rules are cheap to test.

import {
  dayKeyForTimezone,
  dayStartForDayKey,
  daysBetweenDayKeys,
  shiftDayKey,
} from "../../shared/institutionDay";

/** A date as written on the page. `year` is null when only month and day are. */
export interface WrittenDate {
  year: number | null;
  month: number;
  day: number;
}

/**
 * The oldest a scan's work date can be, in days before it arrived. An older
 * written date is more likely a misread or a date in the worksheet's printing
 * than the day a child did it.
 */
export const WRITTEN_DATE_MAX_AGE_DAYS = 366;

const NOON_MS = 12 * 60 * 60 * 1000;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Sanitize the model's `writtenDate` field; anything malformed is null. */
export function normalizeWrittenDate(raw: unknown): WrittenDate | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { year?: unknown; month?: unknown; day?: unknown };
  const month = Number(value.month);
  const day = Number(value.day);
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  if (value.year === null || value.year === undefined || value.year === "") {
    return { year: null, month, day };
  }
  const year = Number(value.year);
  if (!Number.isInteger(year) || year < 0) return null;
  // A two-digit year ("9/17/26") is this century.
  if (year < 100) return { year: 2000 + year, month, day };
  if (year < 1000) return null;
  return { year, month, day };
}

function dayKeyOf(year: number, month: number, day: number): string | null {
  const key = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  // Reject a day the month doesn't have (Feb 30), which Date.UTC would roll over.
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.toISOString().slice(0, 10) === key ? key : null;
}

/**
 * How far ahead of the arrival day a date with no year may fall and still be
 * read as ahead (so Now): a packet dated for later in the week, or a misread.
 * Further than that, the date is last year's.
 */
export const WRITTEN_DATE_AHEAD_DAYS = 31;

/**
 * The school day a written date names, or null to keep the scan dated by its
 * arrival ("Now"). A date with no year is the latest such day on or before
 * the arrival day ("9-17" scanned in May is last September), unless it falls
 * within a month after it ("12-4" scanned on Dec 3, "1-5" scanned on Dec 20).
 * Null when the date is the arrival day itself (nothing to correct), after it
 * (a misread or a sheet dated ahead), or more than a year before it.
 */
export function writtenDateDayKey(
  written: WrittenDate | null,
  receivedDayKey: string,
): string | null {
  if (!written) return null;
  let key: string | null = null;
  if (written.year === null) {
    const receivedYear = Number(receivedDayKey.slice(0, 4));
    for (const year of [receivedYear + 1, receivedYear, receivedYear - 1]) {
      // A Feb 29 exists only in some of these years.
      const candidate = dayKeyOf(year, written.month, written.day);
      if (!candidate) continue;
      if (candidate >= receivedDayKey) {
        if (daysBetweenDayKeys(receivedDayKey, candidate) <= WRITTEN_DATE_AHEAD_DAYS) {
          return null;
        }
        continue;
      }
      key = candidate;
      break;
    }
  } else {
    key = dayKeyOf(written.year, written.month, written.day);
  }
  if (!key || key >= receivedDayKey) return null;
  if (daysBetweenDayKeys(key, receivedDayKey) > WRITTEN_DATE_MAX_AGE_DAYS) {
    return null;
  }
  return key;
}

/**
 * The earliest day a scan received on `receivedDayKey` can be dated, by the
 * page or by staff: a year before it arrived.
 */
export function earliestWorkDayKey(receivedDayKey: string): string {
  return shiftDayKey(receivedDayKey, -WRITTEN_DATE_MAX_AGE_DAYS);
}

/** Whether a string is a well-formed calendar day key (YYYY-MM-DD). */
export function isDayKey(value: string): boolean {
  if (!DAY_KEY.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  return dayKeyOf(year, month, day) === value;
}

/**
 * The stored form of a work date: noon, school time, on that day. A written
 * date has no time of day; noon keeps it on the same day however a reader
 * renders it.
 */
export function workDateForDayKey(dayKey: string, timeZone: string): number {
  return dayStartForDayKey(dayKey, timeZone) + NOON_MS;
}

/** The work date a written date resolves to, or undefined for "Now". */
export function resolveWorkDate(
  written: WrittenDate | null,
  receivedAt: number,
  timeZone: string,
): number | undefined {
  const key = writtenDateDayKey(written, dayKeyForTimezone(receivedAt, timeZone));
  return key ? workDateForDayKey(key, timeZone) : undefined;
}

/**
 * When a portfolio item's work was done: the date on the page or the one
 * staff set, else when it arrived. Every reader that places scanned work in
 * time reads this, never `_creationTime` directly.
 */
export function portfolioWorkTime(item: {
  workDate?: number;
  _creationTime: number;
}): number {
  return item.workDate ?? item._creationTime;
}
