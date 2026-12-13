/**
 * How a scholar-built app's time reads on the teacher Apps page: each row's
 * Building / Playing bar, and the drawer's table and day-by-day chart.
 * Durations go through School › Screen time's own formatter
 * (`formatScreenMinutes`), so "1h 50m" means the same thing on both pages.
 * Pure: no Convex or DOM imports. Tests: appTime.test.ts.
 */

import type { AppTimeSplit, ScholarAppDetail } from "@/convex/scholarBuiltApps";
import {
  emptyKindMinutes,
  type StretchKind,
} from "@/shared/screenTimeStretches";
import { formatScreenMinutes } from "@/shared/screenTimeWeek";

const MINUTE_MS = 60_000;

/** "—" under a minute, "45m", "1h", "5h 10m". */
export function formatAppTime(ms: number): string {
  return formatScreenMinutes(ms / MINUTE_MS);
}

/** "—" under a minute, "45m", "1h", "5h 10m", from whole minutes. */
export function formatAppMinutes(minutes: number): string {
  return formatScreenMinutes(minutes);
}

/** Building and playing in whole minutes, and their sum. Each part is rounded
 *  first and the total adds the rounded parts, so the drawer's column always
 *  adds up (rounding each cell on its own showed "—" + 1h 14m = 1h 15m). */
export function splitMinutes(split: AppTimeSplit): {
  building: number;
  playing: number;
  total: number;
} {
  const building = Math.round(split.buildingMs / MINUTE_MS);
  const playing = Math.round(split.playingMs / MINUTE_MS);
  return { building, playing, total: building + playing };
}

/** "Nov 12", with the year only when it isn't `now`'s year. */
export function shortDateLabel(at: number, now: number): string {
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** The drawer's second column: "Since Nov 12", or "All time" when nothing
 *  has been counted yet (no stretch to date it from). */
export function sinceColumnLabel(countedSince: number | null, now: number): string {
  return countedSince === null
    ? "All time"
    : `Since ${shortDateLabel(countedSince, now)}`;
}

// ── The rows' bars ─────────────────────────────────────────────────────────

/** Which window the rows' bars measure: the last 7 days, or everything kept. */
export type AppTimeWindow = "week" | "all";


/** The least a full bar stands for, so one short app doesn't fill the
 *  column on its own. */
export const BAR_SCALE_FLOOR_MINUTES = 60;

/** The minutes a full-width row bar stands for: the largest total among the
 *  loaded rows, never under BAR_SCALE_FLOOR_MINUTES. Every bar in the list
 *  shares it, so bars compare across rows. */
export function barScaleMinutes(totals: Iterable<number>): number {
  let max = BAR_SCALE_FLOOR_MINUTES;
  for (const total of totals) {
    if (Number.isFinite(total) && total > max) max = total;
  }
  return max;
}

/** How much of the track building and playing each fill, from 0 to 1,
 *  against the shared scale; together never more than the whole track. */
export function barFractions(
  minutes: { building: number; playing: number },
  scaleMinutes: number,
): { building: number; playing: number } {
  if (!(scaleMinutes > 0)) return { building: 0, playing: 0 };
  const building = Math.min(1, Math.max(0, minutes.building) / scaleMinutes);
  const playing = Math.min(
    1 - building,
    Math.max(0, minutes.playing) / scaleMinutes,
  );
  return { building, playing };
}

/** A bar's exact split, for its hover and screen readers:
 *  "Building 1m · Playing 1h 14m". */
export function barSplitLabel(minutes: {
  building: number;
  playing: number;
}): string {
  return `Building ${formatAppMinutes(minutes.building)} · Playing ${formatAppMinutes(minutes.playing)}`;
}

/** Rows' last known splits, the rows whose read answered null (not an app
 *  the caller may read: a starter copy nobody changed, or one out of reach),
 *  and the window they were read in. */
export type HeldSplits = {
  window: AppTimeWindow;
  splits: ReadonlyMap<string, AppTimeSplit>;
  missing: ReadonlySet<string>;
};

/**
 * The "Most played" order's copy of each row's read (`appRowTime`), carried
 * across the hourly clock tick the way a row's own bar is
 * (useSmoothedQuery): a new answer replaces the held one, a row still
 * loading keeps its last, and a change of window drops everything (the other
 * window's numbers would order the list wrongly). A null answer marks the
 * row missing; an Error holds. Returns `held` itself when nothing changed,
 * so a caller can store it during render without looping. `live` is keyed
 * by session id.
 */
export function nextHeldSplits(
  held: HeldSplits,
  window: AppTimeWindow,
  live: Record<string, unknown>,
): HeldSplits {
  const sameWindow = held.window === window;
  let splits: Map<string, AppTimeSplit> | null = sameWindow ? null : new Map();
  let missing: Set<string> | null = sameWindow ? null : new Set();
  for (const [sessionId, value] of Object.entries(live)) {
    if (value === null) {
      if ((missing ?? held.missing).has(sessionId)) continue;
      missing ??= new Set(held.missing);
      missing.add(sessionId);
      continue;
    }
    const time = rowTimeOf(value);
    if (!time) continue;
    if ((missing ?? held.missing).has(sessionId)) {
      missing ??= new Set(held.missing);
      missing.delete(sessionId);
    }
    const current = (splits ?? held.splits).get(sessionId);
    if (
      current &&
      current.buildingMs === time.buildingMs &&
      current.playingMs === time.playingMs
    ) {
      continue;
    }
    splits ??= new Map(held.splits);
    splits.set(sessionId, time);
  }
  return splits === null && missing === null
    ? held
    : { window, splits: splits ?? held.splits, missing: missing ?? held.missing };
}

function rowTimeOf(value: unknown): AppTimeSplit | null {
  if (typeof value !== "object" || value === null || value instanceof Error) {
    return null;
  }
  const time = (value as { time?: unknown }).time;
  if (typeof time !== "object" || time === null) return null;
  const { buildingMs, playingMs } = time as Partial<AppTimeSplit>;
  return typeof buildingMs === "number" && typeof playingMs === "number"
    ? { buildingMs, playingMs }
    : null;
}

// ── The drawer's day-by-day chart ──────────────────────────────────────────

/** Whole minutes per kind for each day, building and playing only, in the
 *  shape the shared stacked-days chart takes. Rounded the way the table
 *  rounds, so a day's bar and its hover agree with the table. */
export function daysChartMinutes(
  days: ScholarAppDetail["time"]["days"],
): Record<StretchKind, number>[] {
  return days.map((day) => {
    const { building, playing } = splitMinutes(day);
    return { ...emptyKindMinutes(), building, playing };
  });
}
