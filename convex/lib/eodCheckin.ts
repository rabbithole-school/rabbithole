/**
 * Pure helpers for the end-of-day Slack posts (convex/eodCheckin.ts): the
 * day's builds post, the Friday screen-time roundup, the school-local day
 * window, and the delivery ids a retry uses to find what already landed.
 */
import {
  escapeSlackInline,
  escapeSlackText,
  type SlackMessageMetadata,
} from "./slackApi";
import {
  DEFAULT_TIMEZONE,
  dayKeyForTimezone,
  dayStartForTimezone,
  weekdayForTimezone,
} from "../../shared/institutionDay";
import type { Id } from "../_generated/dataModel";
import { formatScreenMinutes } from "../../shared/screenTimeWeek";

/** Every end-of-day message carries this, so a retry can find what landed. */
export const EOD_MESSAGE_EVENT_TYPE = "rabbithole_eod_checkin";

export type DeliveryPart = "builds" | "screenTime" | "screenTimeCharts";

export function deliveryId(checkinId: Id<"eodCheckins">, part: DeliveryPart) {
  return `eod:${checkinId}:${part}`;
}

export function deliveryMetadata(
  checkinId: Id<"eodCheckins">,
  part: DeliveryPart,
): SlackMessageMetadata {
  return {
    event_type: EOD_MESSAGE_EVENT_TYPE,
    event_payload: { delivery_id: deliveryId(checkinId, part) },
  };
}

/**
 * The newest picture of an app a scholar built today: the render-check
 * screenshot the Workshop already takes after every build change.
 */
export interface EodBuildSnapshot {
  scholarId: Id<"users">;
  sessionId: Id<"sessions">;
  scholarName: string;
  sessionTitle: string;
  sessionUrl: string;
  storageId: Id<"_storage">;
}

/**
 * What the check-in row stores so a retry posts the same images. The ids let
 * delivery re-check the roster and the session before posting.
 */
export interface EodBuildSnapshotPost {
  scholarId: Id<"users">;
  sessionId: Id<"sessions">;
  storageId: Id<"_storage">;
  /** Plain session title: the upload's title and the image's alt text. */
  title: string;
  /** mrkdwn line above the image: who built it, linked to the session. */
  caption: string;
}

// Session titles are free text. Slack refuses a whole message over one long
// field (alt text 2,000 characters, section 3,000), so names are capped well
// under that.
const BUILD_TITLE_MAX_CHARS = 120;
const BUILD_NAME_MAX_CHARS = 80;

function capChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

export function renderBuildSnapshotPost(
  snapshot: EodBuildSnapshot,
): EodBuildSnapshotPost {
  const title =
    capChars(snapshot.sessionTitle.replace(/\s+/g, " ").trim(), BUILD_TITLE_MAX_CHARS) ||
    "Untitled app";
  // The caption is Slack mrkdwn in a section block. escapeSlackInline strips
  // markup delimiters from the names; a `|` would end the link label.
  const name =
    escapeSlackInline(capChars(snapshot.scholarName, BUILD_NAME_MAX_CHARS)) ||
    "A scholar";
  const label = escapeSlackInline(title).replace(/\s*\|\s*/g, " ") || "Untitled app";
  return {
    scholarId: snapshot.scholarId,
    sessionId: snapshot.sessionId,
    storageId: snapshot.storageId,
    title,
    caption: `*${name}* · <${snapshot.sessionUrl}|${label}>`,
  };
}

/**
 * Each build as blocks: the scholar's name, linked to the session, above the
 * screenshot. `fileId` is the private upload an image block shows by id, which
 * keeps the screenshots in one message posted in order rather than in file
 * shares Slack posts whenever it gets to them.
 */
export function buildSnapshotBlocks(
  uploads: Array<{ fileId: string; post: EodBuildSnapshotPost }>,
): unknown[] {
  return uploads.flatMap(({ fileId, post }) => [
    { type: "section", text: { type: "mrkdwn", text: post.caption } },
    {
      type: "image",
      slack_file: { id: fileId },
      alt_text: `Screenshot of ${post.title}`,
    },
  ]);
}

/** The builds post's notification text. */
export function buildsPostText(dateLabel: string): string {
  return `Today's builds (${dateLabel})`;
}

/** The day's builds post: a plain header, then each build. */
export function buildsPostBlocks(
  dateLabel: string,
  uploads: Array<{ fileId: string; post: EodBuildSnapshotPost }>,
): unknown[] {
  return [
    {
      type: "section",
      text: { type: "mrkdwn", text: `*Today's builds* (${dateLabel})` },
    },
    ...buildSnapshotBlocks(uploads),
  ];
}

export interface EodWeekScreenTime {
  /** School-local day keys, Saturday and Friday. */
  startDayKey: string;
  endDayKey: string;
  /** Weekdays in the window the school was open (closures skipped). */
  schoolDays: number;
  /** The same count for the week before, for the change from last week. */
  lastWeekSchoolDays?: number;
  /** Test accounts are already left out. */
  scholars: Array<{
    scholarId: string;
    name: string;
    /** That scholar's row on School › Screen time, for this same week. */
    url: string;
    inSchoolMinutes: number;
    outsideSchoolMinutes: number;
    /** Their own app on screen near their own turns. */
    buildingMinutes: number;
    /** Their own app on screen the rest of the time. */
    playingMinutes: number;
    /** The week before; absent when they had no BunnyPad time then. */
    lastWeek?: { inSchoolMinutes: number; outsideSchoolMinutes: number };
  }>;
}

/**
 * This week with last week's time beside each scholar, for the change from
 * last week. A scholar with no BunnyPad time last week gets no comparison.
 */
export function withLastWeek(
  thisWeek: EodWeekScreenTime,
  lastWeek: EodWeekScreenTime | null,
): EodWeekScreenTime {
  if (!lastWeek) return thisWeek;
  const before = new Map(lastWeek.scholars.map((scholar) => [scholar.scholarId, scholar]));
  return {
    ...thisWeek,
    lastWeekSchoolDays: lastWeek.schoolDays,
    scholars: thisWeek.scholars.map((scholar) => {
      const then = before.get(scholar.scholarId);
      return then && then.inSchoolMinutes + then.outsideSchoolMinutes >= 1
        ? {
            ...scholar,
            lastWeek: {
              inSchoolMinutes: then.inSchoolMinutes,
              outsideSchoolMinutes: then.outsideSchoolMinutes,
            },
          }
        : scholar;
    }),
  };
}

/** "2026-11-07" → "Sat Nov 7". A day key names a calendar day, so read it in UTC. */
function weekDayLabel(dayKey: string): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const weekday = date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
  });
  const monthDay = date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
  return `${weekday} ${monthDay}`;
}

function minutesText(minutes: number): string {
  if (minutes <= 0) return "none";
  return minutes < 1 ? "under 1m" : formatScreenMinutes(minutes);
}

/** ", up 40m from last week": one average against the same average last week. */
function changeText(now: number, before: number | null): string {
  if (before === null) return "";
  const delta = Math.round(now - before);
  if (delta === 0) return ", same as last week";
  return `, ${delta > 0 ? "up" : "down"} ${formatScreenMinutes(Math.abs(delta))} from last week`;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The Friday screen-time roundup, posted as its own message in the class
 * channel: every scholar who used a BunnyPad, by name, then the class median.
 * No guideline and no flags (Andy, 2026-11-17: numbers for "too much" would be
 * premature); the charts in the thread do the comparing. Null when nobody in
 * the class used a BunnyPad.
 */
export function renderWeekScreenTime(
  week: EodWeekScreenTime | undefined,
): string | null {
  if (!week) return null;
  const active = week.scholars.filter(
    (scholar) => scholar.inSchoolMinutes + scholar.outsideSchoolMinutes >= 1,
  );
  if (active.length === 0) return null;
  const hasSchoolDays = week.schoolDays > 0;
  const perSchoolDay = (minutes: number) =>
    hasSchoolDays ? minutes / week.schoolDays : 0;
  const perDay = (minutes: number) => minutes / 7;

  const scholars = [...active].sort((a, b) => a.name.localeCompare(b.name));

  const lines = [
    `**Screen time this week** (${weekDayLabel(week.startDayKey)} – ${weekDayLabel(week.endDayKey)})`,
  ];
  for (const scholar of scholars) {
    const name = `<${scholar.url}|${escapeSlackText(scholar.name)}>`;
    const inSchoolAverage = perSchoolDay(scholar.inSchoolMinutes);
    const outsideAverage = perDay(scholar.outsideSchoolMinutes);
    const lastWeekSchoolDays = week.lastWeekSchoolDays ?? 0;
    const inSchoolBefore =
      scholar.lastWeek && lastWeekSchoolDays > 0
        ? scholar.lastWeek.inSchoolMinutes / lastWeekSchoolDays
        : null;
    const outsideBefore = scholar.lastWeek
      ? perDay(scholar.lastWeek.outsideSchoolMinutes)
      : null;
    const parts: string[] = [];
    if (hasSchoolDays) {
      parts.push(
        scholar.inSchoolMinutes < 1
          ? "none at school"
          : `${minutesText(inSchoolAverage)} a school day at school${changeText(inSchoolAverage, inSchoolBefore)}`,
      );
    }
    parts.push(
      scholar.outsideSchoolMinutes < 1
        ? "none outside school"
        : `${minutesText(outsideAverage)} a day outside school${changeText(outsideAverage, outsideBefore)}`,
    );
    let line = `• ${name}: ${parts.join("; ")}.`;
    if (scholar.buildingMinutes + scholar.playingMinutes >= 1) {
      line += ` Apps they made: ${minutesText(scholar.buildingMinutes)} building, ${minutesText(scholar.playingMinutes)} playing.`;
    }
    lines.push(line);
  }
  const medianOutside = minutesText(
    median(active.map((scholar) => perDay(scholar.outsideSchoolMinutes))),
  );
  lines.push(
    hasSchoolDays
      ? `Class median: ${minutesText(median(active.map((scholar) => perSchoolDay(scholar.inSchoolMinutes))))} a school day at school, ${medianOutside} a day outside school.`
      : `Class median: ${medianOutside} a day outside school.`,
  );
  return lines.join("\n");
}

// End-of-day boundaries in the TARGET institution's timezone. Defaulting to
// Pacific/Honolulu keeps a primary channel byte-identical to the old
// fixed-HST math (Honolulu is UTC-10 year-round), while a second school in
// another zone gets its own "today" window. Delegates to the shared IANA-day
// helper (shared/institutionDay.ts) rather than re-deriving an offset.
export function checkinDayKey(
  ms: number,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  return dayKeyForTimezone(ms, timeZone);
}

export function checkinDayStartMs(
  ms: number,
  timeZone: string = DEFAULT_TIMEZONE,
): number {
  return dayStartForTimezone(ms, timeZone);
}

export function isCheckinWeekend(
  ms: number,
  timeZone: string = DEFAULT_TIMEZONE,
): boolean {
  const day = weekdayForTimezone(ms, timeZone);
  return day === 0 || day === 6;
}

/** Teacher-facing calendar date ("Monday, July 27") in the institution's
 *  timezone. Byte-identical to the old fixed-HST label for the primary. */
export function checkinDateLabel(
  ms: number,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date(ms));
}
/**
 * Neutralize disguised Slack links in text built from free text, such as a
 * scholar's display name. Links to our own app (the deep links we supplied)
 * pass through; anything else is flattened to its visible label.
 */
export function sanitizeEodSlackText(
  text: string,
  allowedBase: string,
): string {
  return text.replace(
    /<([^|>\s]+)\|([^>]+)>/g,
    (match, url: string, label: string) =>
      allowedBase && url.startsWith(allowedBase) ? match : label,
  );
}

/**
 * A scholar's week split into school-hours and outside-school minutes. The
 * bell schedule already put each day's minutes on one side; on a day the
 * scholar was marked absent (`absentDayKeys`), every minute counts as outside.
 */
export function schoolSplitMinutes(
  days: ReadonlyArray<{
    dayKey: string;
    totals: { measuredMinutes: number; outsideSchool: { measuredMinutes: number } };
  }>,
  absentDayKeys: ReadonlySet<string>,
): { inSchoolMinutes: number; outsideSchoolMinutes: number } {
  let inSchoolMinutes = 0;
  let outsideSchoolMinutes = 0;
  for (const day of days) {
    const outside = absentDayKeys.has(day.dayKey)
      ? day.totals.measuredMinutes
      : day.totals.outsideSchool.measuredMinutes;
    outsideSchoolMinutes += outside;
    inSchoolMinutes += Math.max(0, day.totals.measuredMinutes - outside);
  }
  return { inSchoolMinutes, outsideSchoolMinutes };
}
