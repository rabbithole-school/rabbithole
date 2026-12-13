/**
 * A scholar's last few school days, for a family conversation: what they
 * worked on in Rabbithole each day, and the paper or hands-on activities their
 * class had. Read by the aides' `get_scholar_recent_days`
 * (lib/scholarReadTools.ts), which a parent gets only from the in-app aide
 * (lib/scholarReadPolicy.ts PARENT_AIDE_TOOLS).
 *
 * Summaries yes, raw transcripts no (the contract at the top of
 * convex/parents.ts). Every sentence here comes from a source a family can
 * already read:
 *   - mastery observations under the Tier-1 rule (`isTier1MasteryObservation`,
 *     the same rule `get_scholar_mastery` applies for a parent): the concept
 *     and the observer's evidence summary, never a misconception, never the
 *     transcript excerpt;
 *   - work the family portfolio shows (`familyPortfolioItems`): its title and
 *     caption;
 *   - titles: the session, activity, lesson and unit, and the work's subject.
 *     For a family, a session's own title is never returned (it is generated
 *     from the child's first message): assigned work is titled by its
 *     activity, lesson or unit, and a session the child started on their own
 *     (isSelfStartedSession) is listed only as "a session they started
 *     themselves".
 * Deliberately NOT read: messages, `lastMessagePreview`, the observer's
 * analysis prose (`analyses.summary` / `sessions.analysisSummary`, written
 * for the teacher dashboard and able to mention drift or off-task stretches),
 * concern flags, alerts, teacher observations and completion notes. A
 * session with nothing parent-safe to say returns its titles only.
 *
 * The same shape serves staff; nothing in it is staff-only, and staff have
 * the fuller reads (sessions, transcripts) beside it.
 */

import { v } from "convex/values";
import { internalQuery, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { ROLES } from "./lib/roles";
import { isTier1MasteryObservation } from "./lib/scholarReads";
import { familyPortfolioItems } from "./portfolio";
import { familyMayRead } from "./readingWriting";
import { timeZoneForInstitution } from "./lib/institutionTime";
import { loadInstitutionClosures } from "./masterSchedule";
import { schoolDayStatus, type SchoolClosure } from "../shared/schoolClosures";
import {
  dayEndForDayKey,
  dayKeyForTimezone,
  dayStartForDayKey,
  shiftDayKey,
} from "../shared/institutionDay";
import { workSubjectName } from "./lib/homeworkSubject";
import { readSchedule } from "./lib/scheduleStore";
import { entryTargetsScholar } from "./assignments";
import { withoutUnstartedTileSessions } from "./lib/tileSessions";

/** School days returned when the caller doesn't say: today and the school
 *  day before it. */
export const RECENT_DAYS_DEFAULT = 2;
/** At most a school week. */
export const RECENT_DAYS_MAX = 5;
/** How far back to look for those school days, across weekends and breaks. */
const MAX_CALENDAR_DAYS_BACK = 21;
/** Evidence sentences kept per session: the summary is one or two. */
const SENTENCES_PER_SESSION = 2;

export interface RecentDaySession {
  title: string;
  unit: string | null;
  lesson: string | null;
  activity: string | null;
  subject: string | null;
  /** What the observer saw the child do, from parent-safe mastery evidence.
   *  Empty when there is none: say only what the titles say. */
  whatTheyDid: string[];
}

export interface RecentDayOffline {
  activity: string;
  unit: string | null;
  subject: string | null;
  /** On the class schedule as class time that day. */
  inClass: boolean;
  /** A teacher marked it done. */
  markedDone: boolean;
}

export interface RecentDay {
  day: string; // YYYY-MM-DD, school time
  sessions: RecentDaySession[];
  /** Paper or hands-on activities the class had, off the BunnyPad. */
  offBunnyPad: RecentDayOffline[];
  /** Portfolio pieces from that day the family can already see. */
  sharedWork: { title: string; caption: string | null; subject: string | null }[];
  /** Other parent-safe evidence from that day not tied to a session (a
   *  scanned page, a game). */
  otherEvidence: { concept: string; evidence: string }[];
}

/** The last `count` school days ending today (today counts when it is one),
 *  newest first. */
export function recentSchoolDayKeys(
  todayKey: string,
  count: number,
  closures: readonly SchoolClosure[],
): string[] {
  const days: string[] = [];
  for (let back = 0; back <= MAX_CALENDAR_DAYS_BACK && days.length < count; back++) {
    const key = shiftDayKey(todayKey, -back);
    if (schoolDayStatus(key, closures).schoolDay) days.push(key);
  }
  return days;
}

/** One or two of a session's evidence summaries, deduplicated, in order. */
function sentencesFrom(rows: Doc<"masteryObservations">[]): string[] {
  const out: string[] = [];
  for (const row of [...rows].sort((a, b) => a.observedAt - b.observedAt)) {
    const text = row.evidenceSummary.trim();
    if (!text || out.includes(text)) continue;
    out.push(text);
    if (out.length >= SENTENCES_PER_SESSION) break;
  }
  return out;
}

/** True for sessions that are not the child's own day of work. */
function skipSession(session: Doc<"sessions">): boolean {
  return (
    session.isTestDrive === true ||
    session.isOffline === true ||
    session.seedExemplar === true ||
    session.teacherArchivedAt !== undefined
  );
}

/** Stands in for a self-started session's title in a family's read. */
export const SELF_STARTED_SESSION_TITLE = "A session they started themselves";
/** A family's title for assigned work with no activity, lesson or unit title. */
export const ASSIGNED_SESSION_TITLE = "Class work";

/**
 * A session the child started on their own, with nothing a teacher set
 * behind it: no assignment, activity, lesson or unit, or a unit the scholar
 * wrote themselves (Independent Study, `units.authorScholarId`). Its title is
 * generated from the child's first message and its unit title is the
 * child's own, so both are effectively the child's words. Pure.
 */
export function isSelfStartedSession(
  session: Pick<Doc<"sessions">, "assignmentId" | "activityId" | "lessonId" | "unitId">,
  unit: Pick<Doc<"units">, "authorScholarId"> | null,
): boolean {
  if (session.assignmentId) return false;
  if (unit?.authorScholarId) return true;
  return !session.activityId && !session.lessonId && !session.unitId;
}

/**
 * `audience` is required on purpose: "parent" withholds what a child started
 * on their own (school is a safe space; what a child shares at school stays
 * at school), "staff" sees every title.
 */
export async function readScholarRecentDays(
  ctx: QueryCtx,
  scholar: Doc<"users">,
  nowMs: number,
  requestedDays: number | undefined,
  audience: "parent" | "staff",
): Promise<{ timeZone: string; days: RecentDay[] }> {
  const count = Math.max(
    1,
    Math.min(RECENT_DAYS_MAX, Math.floor(requestedDays ?? RECENT_DAYS_DEFAULT)),
  );
  const timeZone = await timeZoneForInstitution(ctx, scholar.institutionId);
  const closures = await loadInstitutionClosures(ctx, scholar.institutionId);
  const dayKeys = recentSchoolDayKeys(dayKeyForTimezone(nowMs, timeZone), count, closures);
  if (dayKeys.length === 0) return { timeZone, days: [] };

  const windowStart = dayStartForDayKey(dayKeys[dayKeys.length - 1], timeZone);
  const windowEnd = dayEndForDayKey(dayKeys[0], timeZone);
  const dayOf = (ms: number) => dayKeyForTimezone(ms, timeZone);

  // ── Rabbithole sessions, by the day of their last message ────────────────
  const sessionRows = await ctx.db
    .query("sessions")
    .withIndex("by_user_last_message", (q) =>
      q.eq("userId", scholar._id).gte("lastMessageAt", windowStart).lte("lastMessageAt", windowEnd),
    )
    .collect();
  const sessions = await withoutUnstartedTileSessions(
    ctx,
    sessionRows.filter((s) => !skipSession(s)),
  );

  // ── Parent-safe mastery evidence in the window ──────────────────────────
  const observations = (
    await ctx.db
      .query("masteryObservations")
      .withIndex("by_scholar_observedAt", (q) =>
        q.eq("scholarId", scholar._id).gte("observedAt", windowStart).lte("observedAt", windowEnd),
      )
      .collect()
  ).filter((o) => !o.isSuperseded && isTier1MasteryObservation(o));
  const evidenceBySession = new Map<string, Doc<"masteryObservations">[]>();
  const unanchored: Doc<"masteryObservations">[] = [];
  for (const o of observations) {
    if (o.sessionId) {
      const list = evidenceBySession.get(o.sessionId) ?? [];
      list.push(o);
      evidenceBySession.set(o.sessionId, list);
    } else {
      unanchored.push(o);
    }
  }

  const titleOf = async <T extends "units" | "lessons" | "activities">(id: Id<T> | undefined) => {
    if (!id) return null;
    const doc = (await ctx.db.get(id)) as { title?: string } | null;
    return doc?.title ?? null;
  };

  const byDay = new Map<string, RecentDay>(
    dayKeys.map((day) => [day, { day, sessions: [], offBunnyPad: [], sharedWork: [], otherEvidence: [] }]),
  );

  for (const session of sessions.sort((a, b) => (a.lastMessageAt ?? 0) - (b.lastMessageAt ?? 0))) {
    const day = byDay.get(dayOf(session.lastMessageAt ?? session._creationTime));
    if (!day) continue;
    const unit = session.unitId ? await ctx.db.get(session.unitId) : null;
    if (audience === "parent" && isSelfStartedSession(session, unit)) {
      // Neither the title nor the observer's evidence: both describe what
      // the child chose to talk about.
      day.sessions.push({
        title: SELF_STARTED_SESSION_TITLE,
        unit: null,
        lesson: null,
        activity: null,
        subject: null,
        whatTheyDid: [],
      });
      continue;
    }
    const [unitTitle, lessonTitle, activityTitle] = await Promise.all([
      titleOf(session.unitId),
      titleOf(session.lessonId),
      titleOf(session.activityId),
    ]);
    day.sessions.push({
      // A session's own title is generated from the child's first message,
      // assigned or not, so a family sees what the teacher set instead.
      title:
        audience === "parent"
          ? (activityTitle ?? lessonTitle ?? unitTitle ?? ASSIGNED_SESSION_TITLE)
          : session.title,
      unit: unitTitle,
      lesson: lessonTitle,
      activity: activityTitle,
      subject: await workSubjectName(ctx, {
        activityId: session.activityId,
        unitId: session.unitId,
      }),
      whatTheyDid: sentencesFrom(evidenceBySession.get(session._id) ?? []),
    });
  }

  for (const o of unanchored) {
    const day = byDay.get(dayOf(o.observedAt));
    const evidence = o.evidenceSummary.trim();
    if (day && evidence) day.otherEvidence.push({ concept: o.conceptLabel, evidence });
  }

  // ── Paper and hands-on activities, off the BunnyPad ─────────────────────
  // Two sources: what a teacher marked done (activityCompletions; the
  // scholar's own "I did it" on take-home work is left out) and what the
  // class schedule put on as class time that day.
  const offline = new Map<string, RecentDayOffline & { day: string }>();
  const activityCache = new Map<string, Doc<"activities"> | null>();
  const offlineActivity = async (id: Id<"activities">) => {
    if (!activityCache.has(id)) activityCache.set(id, await ctx.db.get(id));
    const activity = activityCache.get(id) ?? null;
    return activity && activity.kind === "offline" ? activity : null;
  };
  const addOffline = async (
    dayKey: string,
    activity: Doc<"activities">,
    unitId: Id<"units"> | undefined,
    flags: { inClass?: boolean; markedDone?: boolean },
  ) => {
    if (!byDay.has(dayKey)) return;
    const key = `${dayKey}:${activity._id}`;
    const existing = offline.get(key);
    if (existing) {
      existing.inClass ||= flags.inClass === true;
      existing.markedDone ||= flags.markedDone === true;
      return;
    }
    let resolvedUnit = unitId;
    if (!resolvedUnit && activity.lessonId) {
      resolvedUnit = (await ctx.db.get(activity.lessonId))?.unitId;
    }
    offline.set(key, {
      day: dayKey,
      activity: activity.title,
      unit: await titleOf(resolvedUnit),
      subject: await workSubjectName(ctx, { activityId: activity._id, unitId: resolvedUnit }),
      inClass: flags.inClass === true,
      markedDone: flags.markedDone === true,
    });
  };

  const completions = await ctx.db
    .query("activityCompletions")
    .withIndex("by_scholar_completedAt", (q) =>
      q.eq("scholarId", scholar._id).gte("completedAt", windowStart).lte("completedAt", windowEnd),
    )
    .collect();
  for (const completion of completions) {
    if (completion.source === "scholar_home") continue;
    const activity = await offlineActivity(completion.activityId);
    if (activity) {
      await addOffline(dayOf(completion.completedAt), activity, completion.unitId, { markedDone: true });
    }
  }

  // Assignments carry their roster as a snapshot list with no by-scholar
  // index; the homework plan reads them the same way (parents.ts).
  for (const assignment of await ctx.db.query("assignments").collect()) {
    if (assignment.archivedAt !== undefined) continue;
    if (!assignment.scholarIds.some((id) => id === scholar._id)) continue;
    for (const entry of await readSchedule(ctx, assignment)) {
      if (entry.mode !== "classFocus" || !entryTargetsScholar(entry, scholar._id)) continue;
      const at = entry.setAt ?? entry.startsAt;
      if (at === undefined || at < windowStart || at > windowEnd) continue;
      const activity = await offlineActivity(entry.activityId);
      if (activity) await addOffline(dayOf(at), activity, assignment.unitId, { inClass: true });
    }
  }
  for (const item of offline.values()) {
    const { day, ...rest } = item;
    byDay.get(day)?.offBunnyPad.push(rest);
  }

  // ── Work the family can already see in the portfolio ────────────────────
  for (const item of await familyPortfolioItems(ctx, scholar._id, { hydrate: false })) {
    if (item._creationTime < windowStart || item._creationTime > windowEnd) continue;
    byDay.get(dayOf(item._creationTime))?.sharedWork.push({
      title: item.title,
      caption: "aiCaption" in item ? (item.aiCaption ?? null) : null,
      subject: item.subject ?? null,
    });
  }

  return { timeZone, days: dayKeys.map((key) => byDay.get(key)!) };
}

const args = {
  scholarId: v.id("users"),
  /** School days to return, newest first; default 2, at most 5. */
  days: v.optional(v.number()),
};

/** For the parent aide's tool. The caller has already resolved `scholarId`
 *  within the parent's own children (their guardianships). */
export const forParentAide = internalQuery({
  args,
  handler: async (ctx, { scholarId, days }) => {
    const scholar = await ctx.db.get(scholarId);
    if (!familyMayRead(scholar)) return null;
    // t11-ok: picks school days by date; the tool reads once per call.
    return await readScholarRecentDays(ctx, scholar, Date.now(), days, "parent");
  },
});

/** For the staff aides. The caller has already resolved `scholarId` within
 *  the staff member's institution lens. */
export const forStaffAide = internalQuery({
  args,
  handler: async (ctx, { scholarId, days }) => {
    const scholar = await ctx.db.get(scholarId);
    if (!scholar || scholar.role !== ROLES.SCHOLAR) return null;
    // t11-ok: picks school days by date; the tool reads once per call.
    return await readScholarRecentDays(ctx, scholar, Date.now(), days, "staff");
  },
});
