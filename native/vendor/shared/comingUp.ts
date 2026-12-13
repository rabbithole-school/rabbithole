import { dayKeyForTimezone } from "./institutionDay";

/**
 * Shared pure grouping for the scholar "Coming up" lookahead. The Convex query
 * resolves the horizon (the next 5 open school days) and the enriched planned
 * rows; this file owns the group-by-day shape so it can be unit-tested without
 * a backend.
 *
 * Coming up is planned CLASS work that hasn't started yet. Homework is not
 * here: every live homework item, whatever its due date, is in the Homework
 * section (shared/homeworkList.ts), which renders above this card.
 *
 * It is a FORECAST, not a todo (T4): rows are non-actionable and this module
 * never decides launchability — the live/planned `setAt` boundary still governs
 * whether a scholar can start anything.
 */

export type ComingUpPlanned = {
  kind: "planned";
  assignmentId: string;
  activityId: string;
  activityTitle: string;
  unitTitle: string | null;
  unitEmoji: string | null;
  teacherName: string | null;
  startsAt: number;
};

export type ComingUpEntry = ComingUpPlanned;

export type ComingUpDayGroup = {
  dayKey: string;
  entries: ComingUpEntry[];
};

const MINUTE_MS = 60_000;

/**
 * The `now` a Coming up card should send to `comingUpForSelf` at wall-clock
 * `t`, given the `now` it is sending (`current`) and the `rollsAt` from the
 * last answer. The answer only changes when the institution-local day does,
 * so the card keeps `current` until `rollsAt` passes, then moves to the
 * current minute, which makes the query run again for the new day.
 *
 * `rollsAt` is undefined before the first answer and from a server that
 * predates the field. The card then moves every minute, as it always did.
 *
 * Cards check this on a one-minute timer rather than one long timeout. A
 * sleeping device pauses timers, and a timeout due at midnight could fire
 * hours late in the morning; a minute timer catches up within a minute of
 * waking. A check that keeps `current` costs nothing, because React skips
 * a state update to the same value and the query args don't change.
 */
export function comingUpClock(
  current: number,
  rollsAt: number | undefined,
  t: number,
): number {
  if (rollsAt !== undefined && t < rollsAt) return current;
  return Math.floor(t / MINUTE_MS) * MINUTE_MS;
}

/**
 * The wall-clock start of a PLANNED (not-yet-live) placement — e.g. "10:30 AM".
 * Planned rows have no deadline, so this is what fills their status slot. The
 * day heading above already says "Starts tomorrow", so the chip carries the
 * time alone; "starts" or "planned" there would restate it (T3).
 */
export function formatStartTime(startsAt: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(startsAt));
  } catch {
    return "";
  }
}

/**
 * Group the lookahead by institution-local day, in horizon order.
 *
 * Planned previews are included for every day in the horizon (including the
 * next open school day), because `todayScheduleForSelf` exposes only TODAY's
 * planned entries — a placement committed for tomorrow is otherwise invisible
 * to the scholar. Callers must pass ONLY committed-`startsAt` placements here.
 * Days outside the horizon are dropped; empty days produce no group.
 */
export function buildComingUpGroups({
  planned,
  horizonDayKeys,
  timeZone,
}: {
  planned: ComingUpPlanned[];
  horizonDayKeys: string[];
  timeZone: string;
}): ComingUpDayGroup[] {
  const horizon = new Set(horizonDayKeys);
  const byDay = new Map<string, ComingUpEntry[]>();

  for (const item of planned) {
    const dayKey = dayKeyForTimezone(item.startsAt, timeZone);
    if (!horizon.has(dayKey)) continue;
    const bucket = byDay.get(dayKey);
    if (bucket) bucket.push(item);
    else byDay.set(dayKey, [item]);
  }

  const groups: ComingUpDayGroup[] = [];
  for (const dayKey of horizonDayKeys) {
    const entries = byDay.get(dayKey);
    if (!entries || entries.length === 0) continue;
    entries.sort((a, b) => a.startsAt - b.startsAt);
    groups.push({ dayKey, entries });
  }
  return groups;
}
