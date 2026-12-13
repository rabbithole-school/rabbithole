// Time in a scholar's own app (a session code artifact): building vs playing.
//
// ONE building rule, read in two places:
//   • School › Screen time (convex/deviceActivity.ts → dailyUsage), whose strip
//     labels the two parts "App building" / "Playing own app"
//     (shared/screenTimeStretches.ts);
//   • the teacher Apps page (convex/scholarBuiltApps.ts → appDetail and
//     appRowTime), and the staff aide's transcript read
//     (lib/scholarReads.ts → readSessionTranscript), through
//     readScholarAppTime / readScholarAppWindow below.
// The two surfaces split a minute the same way but do not count the same
// minutes: Screen time labels only measured BunnyPad foreground time, while
// the Apps page counts every touch-tracked row for the app, laptop included,
// and leaves untracked rows out of its totals.
//
// BUILDING is the app on screen within the windows around the scholar's own
// App designer (Edit mode) requests and the replies to them
// (shared/screenTime.ts → activeWindowsFromTurns). PLAYING is the rest of its
// time on screen. Only designer-thread rows vouch (shared/workshopMode.ts →
// messageThread): a Play-mode chat with the tutor is playing, not building. A
// turn a staff member typed in the scholar's session is not theirs (TRA-515),
// and neither is one the app itself sent (`inputModality: "app"`).
//
// TENANT. Sessions and play rows from a school the scholar has since left are
// that school's record, not this one's (TRA-637, as Screen time does): only
// rows whose school (unstamped = the primary school's) is the scholar's
// current school count.

import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { AppTimeSplit, ScholarAppDetail } from "../scholarBuiltApps";
import { freePlayLineage } from "./freePlayLineage";
import {
  APP_PLAY_RETENTION_MS,
  appPlayDurationMs,
  isUntouchedAppPlay,
} from "../../shared/appPlaySession";
import {
  ACTIVE_TURN_CAP_MS,
  activeWindowsFromTurns,
  clipInterval,
  intersectIntervals,
  mergeIntervals,
  overlapMs,
  totalMs,
  type Interval,
} from "../../shared/screenTime";
import { messageThread } from "../../shared/workshopMode";
import {
  dayKeyForTimezone,
  dayStartForDayKey,
  shiftDayKey,
} from "../../shared/institutionDay";
import { timeZoneForInstitution } from "./institutionTime";
import { primaryInstitutionId } from "./primaryInstitution";
import { scholarInstitutionId } from "./scholarEnrollment";

type Db = { db: QueryCtx["db"] };

const DAY_MS = 24 * 60 * 60 * 1000;
/** How many school-local days the drawer's day-by-day bars cover. */
export const APP_TIME_DAYS = 14;

/**
 * How long before a window's start a play row may have started and still be
 * read, so an app put on screen before the window and left there clips into
 * it. A touch-tracked row ends ten minutes after its last touch, so a row
 * longer than this is a host that heartbeated all night.
 */
export const APP_PLAY_LOOKBACK_MS = 12 * 60 * 60 * 1000;

/**
 * The part of `onScreen` (one session's app on screen) that falls within the
 * windows around the scholar's own designer turns in that session: the
 * building time. The result is disjoint, ascending, and inside `onScreen`.
 *
 * A turn up to ACTIVE_TURN_CAP_MS outside an interval can still vouch for part
 * of it, so each transcript read is padded by the cap, and intervals whose
 * padded reads touch share one read. Only the scholar's turns and the replies
 * are read (tool and system rows are skipped), which keeps a busy week well
 * inside the read limits. Timestamps, roles and threads only; no message
 * content leaves this function.
 */
export async function builderActiveIntervals(
  ctx: Db,
  sessionId: Id<"sessions">,
  onScreen: readonly Interval[],
): Promise<Interval[]> {
  const groups: { read: Interval; intervals: Interval[] }[] = [];
  for (const interval of mergeIntervals(onScreen)) {
    const read = {
      start: interval.start - ACTIVE_TURN_CAP_MS,
      end: interval.end + ACTIVE_TURN_CAP_MS,
    };
    const last = groups[groups.length - 1];
    if (last && read.start <= last.read.end) {
      last.read.end = Math.max(last.read.end, read.end);
      last.intervals.push(interval);
    } else {
      groups.push({ read, intervals: [interval] });
    }
  }

  const active: Interval[] = [];
  for (const group of groups) {
    const turnsOf = (role: "user" | "assistant") =>
      ctx.db
        .query("messages")
        .withIndex("by_session_role", (q) =>
          q
            .eq("sessionId", sessionId)
            .eq("role", role)
            .gte("_creationTime", group.read.start)
            .lte("_creationTime", group.read.end),
        )
        .collect();
    const [userTurns, replies] = await Promise.all([
      turnsOf("user"),
      turnsOf("assistant"),
    ]);
    const windows = activeWindowsFromTurns(
      [
        ...userTurns
          .filter(
            (message) =>
              !message.byStaff &&
              message.inputModality !== "app" &&
              messageThread(message) === "designer",
          )
          .map((message) => ({
            role: message.role,
            createdAt: message._creationTime,
          })),
        // A reply row is created when streaming starts; it ends at its last
        // stream activity.
        ...replies
          .filter((message) => messageThread(message) === "designer")
          .map((message) => ({
            role: message.role,
            createdAt: Math.max(
              message._creationTime,
              message.lastStreamActivityAt ?? 0,
            ),
          })),
      ].sort((a, b) => a.createdAt - b.createdAt),
    );
    active.push(...intersectIntervals(group.intervals, windows));
  }
  return mergeIntervals(active);
}

/**
 * Which school a scholar's app time belongs to: their current one. A session
 * or play row counts only when its school (unstamped = the primary school's)
 * is that school. Null when the scholar has none, and then nothing counts.
 */
export async function scholarAppTenant(
  ctx: Db,
  scholarId: Id<"users">,
): Promise<{ owns: (institutionId: Id<"institutions"> | undefined) => boolean }> {
  const current = await scholarInstitutionId(ctx, scholarId);
  const primary = await primaryInstitutionId(ctx);
  return {
    owns: (institutionId) =>
      current !== undefined && (institutionId ?? primary) === current,
  };
}

/**
 * A play row's on-screen interval clipped to `window`, when the row counts
 * toward an app's time at all: its school is the scholar's current one and
 * it is not an untouched row (shared/appPlaySession.ts → isUntouchedAppPlay).
 * Null otherwise. Whether it is touch-tracked is the caller's next question.
 * The one rule for both an app's own time (below) and the Apps page's "Most
 * played" ranking (scholarBuiltApps.playedForScholars), so the ranking never
 * counts a row the row's bar leaves out.
 */
export function countedPlayInterval(
  row: Doc<"appPlaySessions">,
  tenant: { owns: (institutionId: Id<"institutions"> | undefined) => boolean },
  window: Interval,
  now: number,
): Interval | null {
  if (!tenant.owns(row.institutionId)) return null;
  if (isUntouchedAppPlay(row, now)) return null;
  return clipInterval(
    { start: row.startedAt, end: row.startedAt + appPlayDurationMs(row) },
    window,
  );
}

type AppIntervals = {
  /** Touch-tracked on-screen intervals, clipped to the window. */
  onScreen: Interval[];
  /** The building part of `onScreen`. */
  building: Interval[];
  /** On-screen intervals from builds that recorded no touches. */
  untracked: Interval[];
  /** Start of the earliest touch-tracked row counted; null when none. */
  countedSince: number | null;
};

/**
 * The app's intervals from `since` on, over its free-play lineage (the same
 * scholar's sessions only; lib/freePlayLineage.ts) in the scholar's current
 * school. Only touch-tracked rows count. An untouched one (the app came to
 * the foreground on a locked BunnyPad; shared/appPlaySession.ts →
 * isUntouchedAppPlay) is skipped. A row from an older build that recorded no
 * touches can include hours with the folio closed, so it is kept apart and
 * never added to the totals.
 *
 * `since` places only the window's START. Its end stays open: a row already
 * ends at its last check-in, never at a clock, and the Apps page passes an
 * hour-floored `now`, so clipping at it would hide everything played since
 * the hour began. Rows are read per session by index from
 * `since - APP_PLAY_LOOKBACK_MS`, so a short window reads a short range.
 */
async function collectAppIntervals(
  ctx: Db,
  session: Doc<"sessions">,
  lineage: readonly Doc<"sessions">[],
  since: number,
  now: number,
): Promise<AppIntervals> {
  const tenant = await scholarAppTenant(ctx, session.userId);
  const window: Interval = { start: since, end: Number.POSITIVE_INFINITY };
  const onScreen: Interval[] = [];
  const building: Interval[] = [];
  const untracked: Interval[] = [];
  let countedSince: number | null = null;

  for (const member of lineage) {
    if (member.userId !== session.userId) continue;
    if (!tenant.owns(member.institutionId)) continue;
    const rows = await ctx.db
      .query("appPlaySessions")
      .withIndex("by_session_startedAt", (q) =>
        q
          .eq("sessionId", member._id)
          .gte("startedAt", since - APP_PLAY_LOOKBACK_MS),
      )
      .collect();
    const tracked: Interval[] = [];
    for (const row of rows) {
      if (row.userId !== session.userId) continue;
      const interval = countedPlayInterval(row, tenant, window, now);
      if (!interval) continue;
      if (row.interactionTracked === true) {
        tracked.push(interval);
        countedSince =
          countedSince === null
            ? interval.start
            : Math.min(countedSince, interval.start);
      } else {
        untracked.push(interval);
      }
    }
    if (tracked.length === 0) continue;
    onScreen.push(...tracked);
    building.push(...(await builderActiveIntervals(ctx, member._id, tracked)));
  }
  return { onScreen, building, untracked, countedSince };
}

/** Building vs playing inside `bounds`. Two sessions of the lineage on screen
 *  at once count once; building is always inside on-screen time, so playing
 *  is the difference. */
function splitWithin(intervals: AppIntervals, bounds: Interval): AppTimeSplit {
  const within = (list: Interval[]) =>
    list.flatMap((interval) => clipInterval(interval, bounds) ?? []);
  const onScreenMs = totalMs(within(intervals.onScreen));
  const buildingMs = totalMs(within(intervals.building));
  return { buildingMs, playingMs: Math.max(0, onScreenMs - buildingMs) };
}

export type AppTimeWindow = "week" | "all";

/** Where a window starts: the last 7 × 24 hours, or every row still kept. */
export function appTimeWindowStart(window: AppTimeWindow, now: number): number {
  return window === "week" ? now - 7 * DAY_MS : now - APP_PLAY_RETENTION_MS;
}

/**
 * One window's building vs playing, and nothing else: the Apps list row's
 * read. "week" reads only the last 7 days of play rows and the transcript
 * around them, so a page of rows stays light; "all" reads every kept row.
 */
export async function readScholarAppWindow(
  ctx: Db,
  session: Doc<"sessions">,
  now: number,
  window: AppTimeWindow,
  lineage?: readonly Doc<"sessions">[],
): Promise<AppTimeSplit> {
  const since = appTimeWindowStart(window, now);
  const intervals = await collectAppIntervals(
    ctx,
    session,
    lineage ?? (await freePlayLineage(ctx, session)),
    since,
    now,
  );
  return splitWithin(intervals, { start: since, end: Number.POSITIVE_INFINITY });
}

/**
 * One scholar-built app's full time: both windows, the last 14 school-local
 * days, and the untracked time kept apart. For the Apps page drawer (one app
 * at a time) and the staff aide.
 */
export async function readScholarAppTime(
  ctx: Db,
  session: Doc<"sessions">,
  now: number,
  lineage?: readonly Doc<"sessions">[],
): Promise<ScholarAppDetail["time"]> {
  const since = appTimeWindowStart("all", now);
  const intervals = await collectAppIntervals(
    ctx,
    session,
    lineage ?? (await freePlayLineage(ctx, session)),
    since,
    now,
  );
  const open = Number.POSITIVE_INFINITY;

  // The last APP_TIME_DAYS days in the scholar's school time zone, oldest
  // first, cut at local midnights the way School › Screen time cuts them.
  const institutionId = await scholarInstitutionId(ctx, session.userId);
  const timeZone = await timeZoneForInstitution(ctx, institutionId);
  const today = dayKeyForTimezone(now, timeZone);
  const days = Array.from({ length: APP_TIME_DAYS }, (_, index) => {
    const dayKey = shiftDayKey(today, index - (APP_TIME_DAYS - 1));
    return {
      dayKey,
      ...splitWithin(intervals, {
        start: dayStartForDayKey(dayKey, timeZone),
        end: dayStartForDayKey(shiftDayKey(dayKey, 1), timeZone),
      }),
    };
  });

  return {
    last7Days: splitWithin(intervals, { start: appTimeWindowStart("week", now), end: open }),
    total: splitWithin(intervals, { start: since, end: open }),
    days,
    countedSince: intervals.countedSince,
    untrackedOnScreenMs: Math.max(
      0,
      totalMs(intervals.untracked) -
        overlapMs(intervals.untracked, intervals.onScreen),
    ),
  };
}
