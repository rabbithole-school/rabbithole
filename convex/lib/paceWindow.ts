/**
 * The windows pace is measured over, on the class-day clock
 * (shared/schoolMonths.ts): the Skills pages' Pace lens reads "the last school
 * month" (the last 22 class days, so a break pushes the start back), and the
 * math portrait's term pace counts the class days in its term window.
 *
 * At a school that keeps terms (`reportingPeriods`), a day outside every term
 * is no school: summer, the gaps between terms, and everything after the last
 * term (Andy, 2026-12-11). A school with no terms counts weekdays minus
 * closures.
 *
 * Closures, terms and time zones are read once per institution and cached on
 * the `PaceClock`, since a class matrix asks for up to 64 scholars at once.
 */

import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { loadInstitutionClosures } from "../masterSchedule";
import { timeZoneForInstitution } from "./institutionTime";
import { primaryInstitutionId } from "./primaryInstitution";
import type { SchoolClosure } from "../../shared/schoolClosures";
import { dayKeyForTimezone, dayStartForDayKey, shiftDayKey } from "../../shared/institutionDay";
import {
  classDaysWindowStart,
  closuresOutsideTerms,
  schoolMonthsBetween,
  type TermDays,
} from "../../shared/schoolMonths";

type InstitutionCalendar = {
  closures: SchoolClosure[];
  timeZone: string;
  /** The last day of the school's last term; null when it keeps no terms. */
  lastTermDay: string | null;
};

/**
 * A school's terms as days. `endsAt` is exclusive, midnight after the last
 * day (convex/seed/reportingPeriods.ts: Spring 2027 ends May 27 00:00, "through
 * the Last Day of School (May 26)"). A term with no school set belongs to the
 * primary school, as everywhere terms are read (masterSchedule.aideListTerms).
 * An unknown school gets no terms, never the primary school's: resolve a
 * learner's school with `scholarInstitutionId` before asking.
 */
async function termDays(
  ctx: Pick<QueryCtx, "db">,
  institutionId: Id<"institutions"> | undefined,
  timeZone: string,
): Promise<TermDays[]> {
  if (institutionId === undefined) return [];
  const stamped = await ctx.db
    .query("reportingPeriods")
    .withIndex("by_institution", (q) => q.eq("institutionId", institutionId))
    .collect();
  const takesUnstamped = institutionId === (await primaryInstitutionId(ctx));
  const unstamped = takesUnstamped
    ? await ctx.db
        .query("reportingPeriods")
        .withIndex("by_institution", (q) => q.eq("institutionId", undefined))
        .collect()
    : [];
  return [...stamped, ...unstamped].map((term) => ({
    startDayKey: dayKeyForTimezone(term.startsAt, timeZone),
    endDayKey: dayKeyForTimezone(term.endsAt - 1, timeZone),
  }));
}

export type PaceWindow = {
  startMs: number;
  endMs: number;
  /** Class days in the window ÷ class days in a school month. */
  schoolMonths: number;
};

export class PaceClock {
  private readonly calendars = new Map<string, Promise<InstitutionCalendar>>();

  constructor(
    private readonly ctx: Pick<QueryCtx, "db">,
    readonly now: number,
  ) {}

  private calendar(institutionId: Id<"institutions"> | undefined): Promise<InstitutionCalendar> {
    const key = institutionId ?? "";
    let cached = this.calendars.get(key);
    if (!cached) {
      cached = (async () => {
        const timeZone = await timeZoneForInstitution(this.ctx, institutionId);
        const terms = await termDays(this.ctx, institutionId, timeZone);
        return {
          closures: [...(await loadInstitutionClosures(this.ctx, institutionId)), ...closuresOutsideTerms(terms)],
          timeZone,
          lastTermDay: terms.reduce<string | null>(
            (last, term) => (last === null || term.endDayKey > last ? term.endDayKey : last),
            null,
          ),
        };
      })();
      this.calendars.set(key, cached);
    }
    return cached;
  }

  /** School months on the class-day clock between two instants, both days included. */
  async schoolMonthsBetween(
    institutionId: Id<"institutions"> | undefined,
    startMs: number,
    endMs: number,
  ): Promise<number> {
    if (endMs <= startMs) return 0;
    const { closures, timeZone } = await this.calendar(institutionId);
    return schoolMonthsBetween(dayKeyForTimezone(startMs, timeZone), dayKeyForTimezone(endMs, timeZone), closures);
  }

  /**
   * The last instant of the day that starts the last `classDays` class days
   * ending on the day of `endMs` (both days included): anything at or
   * before it lies at least that many class days back. Null when the
   * calendar doesn't hold that many within reach.
   */
  async classDaysBackEnd(
    institutionId: Id<"institutions"> | undefined,
    endMs: number,
    classDays: number,
  ): Promise<number | null> {
    const { closures, timeZone } = await this.calendar(institutionId);
    const startKey = classDaysWindowStart(dayKeyForTimezone(endMs, timeZone), closures, classDays);
    if (startKey === null) return null;
    return dayStartForDayKey(shiftDayKey(startKey, 1), timeZone) - 1;
  }

  /**
   * The last school month at a learner's school, ending now: the last 22
   * class days, or from the day they joined (`joinedAt`) if that is later
   * (fewer school months, which the lens then withholds as too short). Null
   * when the calendar holds no school month of class at all, and after the
   * school's last term ends: until the next term is entered, nothing says
   * whether school has started again, and work done then would be divided by
   * the last term's class days.
   */
  async lastSchoolMonth(
    institutionId: Id<"institutions"> | undefined,
    joinedAt: number,
  ): Promise<PaceWindow | null> {
    const { closures, timeZone, lastTermDay } = await this.calendar(institutionId);
    const today = dayKeyForTimezone(this.now, timeZone);
    if (lastTermDay !== null && today > lastTermDay) return null;
    const startKey = classDaysWindowStart(today, closures);
    if (startKey === null) return null;
    const windowStart = dayStartForDayKey(startKey, timeZone);
    const startMs = Math.max(windowStart, joinedAt);
    const firstDay = startMs > windowStart ? dayKeyForTimezone(startMs, timeZone) : startKey;
    return { startMs, endMs: this.now, schoolMonths: schoolMonthsBetween(firstDay, today, closures) };
  }
}
