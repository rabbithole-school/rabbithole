/**
 * "Does an adult need to come over?" The observer's one page to a teacher
 * about a scholar's work (Andy, 2026-12-03).
 *
 * Every observer pass answers that yes-or-no question (section 1e of
 * `buildObserverSystemPrompt`). A yes comes with one sentence saying why and
 * the child's own words, and only a yes posts: to the institution's alert
 * channel, @-mentioning the teacher who owns the session. There is no score
 * and no threshold.
 *
 * It replaced the on-task score's pages (`appOffTrackAlert.ts`, deleted): an
 * off-mission page on two readings below 0.45, and an app-stuck page for an
 * app activity with no app. From August to November the off-mission page
 * fired 21 times and was answered once, and it paged a scholar who was
 * solving correctly. A scholar in an app activity with nothing to play or
 * change is now simply a yes.
 *
 * The observer action grounds the quote first (`resolveComeOver` in
 * lib/observerShared.ts: verbatim in a scholar turn, newer than the last
 * alerting pass), then calls `raise` here.
 *
 * Pages post only during the school's own school day (Andy, 2026-12-06). In
 * the evening, on a weekend or on a no-school day the page is recorded and
 * nothing posts.
 *
 * A practice sitting can raise the same page (convex/practiceComeOver.ts,
 * 2026-12-10). It is one alert kind and one Slack format either way; the
 * subject (a chat session or a practice sitting) only decides the words, the
 * link and the dedup key. A practice page has no `sessionId`, and
 * `isPracticeComeOver` tells the two apart for readers.
 */
import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { DEDUP_WINDOW_MS, raiseAlert } from "./alerts";
import { schoolDayEndIfInSession } from "./deviceLock";
import {
  scholarPath,
  scholarSlug,
  siteUrl,
  sessionPath,
  withBase,
} from "./lib/channels";
import { timeZoneForInstitution } from "./lib/institutionTime";
import { isTeacherRole } from "./lib/roles";
import { activeScheduleBlocks } from "./lib/schoolDay";
import { scholarInstitutionId } from "./lib/scholarEnrollment";
import { escapeSlackText } from "./lib/slackApi";

export const COME_OVER_ALERT_KIND = "come_over";

/** How old a child's turn can be and still count as current for a page. */
const PAGE_FRESH_WINDOW_MS = 30 * 60_000;

/**
 * One rule for when a page is about a turn that is still current. The read
 * can lag the child by up to the observer's quiet-stretch wait (or a practice
 * model call), so a turn up to 30 minutes old is fresh; a page about an older
 * turn helps nobody: it never posts.
 */
function isStale(turnAt: number | undefined, now: number): boolean {
  return typeof turnAt === "number" && now - turnAt > PAGE_FRESH_WINDOW_MS;
}

/** One page per session per 12 hours (the alert fabric's default window). */
export function comeOverDedupKey(sessionId: Id<"sessions">): string {
  return `${COME_OVER_ALERT_KIND}:${sessionId}`;
}

/**
 * Off-hours records coalesce on their own key, so a Sunday-night record
 * never holds back a page on Monday morning.
 */
export function comeOverOffHoursDedupKey(sessionId: Id<"sessions">): string {
  return `${comeOverDedupKey(sessionId)}:off_hours`;
}

const PRACTICE_DEDUP_PREFIX = `${COME_OVER_ALERT_KIND}:practice:`;

/**
 * One page per practice sitting, named by the sitting's oldest counted answer
 * (practiceComeOver.ts). Its off-hours record takes the same `:off_hours`
 * suffix as a session's.
 */
export function comeOverPracticeDedupKey(
  firstAttemptId: Id<"practiceAttempts">,
): string {
  return `${PRACTICE_DEDUP_PREFIX}${firstAttemptId}`;
}

export function comeOverPracticeOffHoursDedupKey(
  firstAttemptId: Id<"practiceAttempts">,
): string {
  return `${comeOverPracticeDedupKey(firstAttemptId)}:off_hours`;
}

/**
 * Whether an alert is a come-over page about a practice sitting. Such a page
 * carries no `sessionId`: there is no tutor chat to open or whisper to.
 */
export function isPracticeComeOver(alert: {
  kind: string;
  dedupKey?: string;
}): boolean {
  return (
    alert.kind === COME_OVER_ALERT_KIND &&
    (alert.dedupKey?.startsWith(PRACTICE_DEDUP_PREFIX) ?? false)
  );
}

/**
 * Whether a page may post now: inside the school's school day as its Master
 * Schedule draws it, in its own time zone, on an open day (not a weekend or a
 * closure). That is `schoolDayEndIfInSession`, the definition family freezes
 * already use. A school with no bell schedule has no hours to keep to, so its
 * pages post rather than vanish.
 */
async function schoolIsInSession(
  ctx: MutationCtx,
  institutionId: Id<"institutions">,
  now: number,
): Promise<boolean> {
  if ((await activeScheduleBlocks(ctx, institutionId)).length === 0) return true;
  const timeZone = await timeZoneForInstitution(ctx, institutionId);
  return (
    (await schoolDayEndIfInSession(ctx, institutionId, timeZone, now)) !== null
  );
}

/** Slack member ids are `U…` / `W…`; anything else is not mentioned. */
const SLACK_MEMBER_ID = /^[UW][A-Z0-9]+$/;

/**
 * What shows the child needs someone: their own words, flagged when they
 * came through voice typing.
 */
export type ComeOverEvidence = {
  quote: string;
  spoken?: boolean;
  /** When the child wrote the quoted turn. */
  turnAt?: number;
};

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function asSentence(text: string): string {
  const line = oneLine(text);
  return /[.!?]$/.test(line) ? line : `${line}.`;
}

/**
 * The Slack post, kept pure for tests: who, where, one sentence of why, and
 * the child's words. raiseAlert adds the emoji, bolds the title and appends
 * the session link.
 *
 *   🙋 **Ana Reyes may need you in “Watch a Bird Feeder”**
 *   <@U123> The task needs a bird feeder to watch, and they don't have one.
 *   Ana wrote “there is no feeder here”.
 */
export function buildComeOverMessage(args: {
  scholarName: string;
  where: string;
  why: string;
  evidence: ComeOverEvidence;
  teacherSlackUserId?: string | null;
}): { title: string; body: string } {
  const name = oneLine(args.scholarName) || "A scholar";
  const firstName = name.split(" ")[0];
  const title = `${escapeSlackText(name)} may need you in “${escapeSlackText(oneLine(args.where))}”`;
  const mention =
    args.teacherSlackUserId && SLACK_MEMBER_ID.test(args.teacherSlackUserId)
      ? `<@${args.teacherSlackUserId}> `
      : "";
  const quote = escapeSlackText(oneLine(args.evidence.quote));
  const evidence = args.evidence.spoken
    ? `${escapeSlackText(firstName)} said, through voice typing (so it may be misheard), “${quote}”.`
    : `${escapeSlackText(firstName)} wrote “${quote}”.`;
  return {
    title,
    body: [`${mention}${escapeSlackText(asSentence(args.why))}`, evidence].join(
      "\n",
    ),
  };
}

/**
 * The practice page, in the same format: who, then one line from the model
 * about the work (never the child), such as
 *
 *   🙋 **Ana Reyes may need you in practice**
 *   Nine minutes on regrouping subtraction, five wrong in a row, and 404
 *   given twice for 512 − 128.
 *
 * No teacher is mentioned: practice has no owning session teacher.
 */
export function buildPracticeComeOverMessage(args: {
  scholarName: string;
  evidence: string;
}): { title: string; body: string } {
  const name = oneLine(args.scholarName) || "A scholar";
  const line = asSentence(args.evidence);
  return {
    title: `${escapeSlackText(name)} may need you in practice`,
    body: escapeSlackText(line.charAt(0).toUpperCase() + line.slice(1)),
  };
}

/**
 * The teacher to name: the assignment's teacher, else the unit's. Only a
 * teacher with a TEACHER-role membership in the scholar's own institution is
 * eligible, since the page posts to that institution's channel.
 */
async function owningTeacher(
  ctx: MutationCtx,
  session: Doc<"sessions">,
  institutionId: Id<"institutions">,
): Promise<Doc<"users"> | null> {
  const candidates: Id<"users">[] = [];
  if (session.assignmentId) {
    const assignment = await ctx.db.get(session.assignmentId);
    if (assignment) candidates.push(assignment.teacherId);
  }
  if (session.unitId) {
    const unit = await ctx.db.get(session.unitId);
    if (unit) candidates.push(unit.teacherId);
  }
  for (const teacherId of candidates) {
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", teacherId))
      .collect();
    const inInstitution = memberships.some(
      (m) => isTeacherRole(m.role) && m.institutionId === institutionId,
    );
    if (!inInstitution) continue;
    const teacher = await ctx.db.get(teacherId);
    if (teacher) return teacher;
  }
  return null;
}

/** A chat page: the observer's yes about one session. */
export type ComeOverChatPage = {
  sessionId: Id<"sessions">;
  why: string;
  evidence: ComeOverEvidence;
};

/**
 * A practice page: the model's yes about one practice sitting. `answeredAt`
 * is the miss the question was asked after; it plays the part of a chat
 * page's `turnAt`.
 */
export type ComeOverPracticePage = {
  practice: {
    scholarId: Id<"users">;
    /** The sitting's oldest counted answer, which names the sitting. */
    firstAttemptId: Id<"practiceAttempts">;
    answeredAt: number;
  };
  /** One line about the work, from the model's answer. */
  evidence: string;
};

/**
 * What the shared path needs to know about a page's subject. Everything
 * else (freshness, the 12-hour window, school hours, the alert itself) is
 * the same for a chat page and a practice page.
 */
type PageSubject = {
  scholarId: Id<"users">;
  sessionId?: Id<"sessions">;
  turnAt?: number;
  dedupKey: string;
  offHoursDedupKey: string;
  deepLink: string;
  message: (
    institutionId: Id<"institutions">,
  ) => Promise<{ title: string; body: string }>;
};

/**
 * Skipped: test drives (a teacher's rehearsal), seeded exemplars, archived
 * sessions and offline records: none has a child at a screen right now.
 *
 * Deliberately NOT skipped:
 * - Free play (a legacy copy of an app session). A child there with nothing
 *   to do is exactly a yes.
 * - A finished activity. Finishing changes no rules, and a child still at the
 *   screen and upset needs an adult whether or not the work was handed in.
 * - A session with no owning teacher (a Quest, open chat). The page still
 *   goes to the channel, without a mention.
 * - An adult (lifelong) learner. The off-mission page paged them too:
 *   `scholarInstitutionId` finds their school through their membership.
 */
async function chatSubject(
  ctx: MutationCtx,
  args: ComeOverChatPage,
  now: number,
): Promise<PageSubject | null> {
  const session = await ctx.db.get(args.sessionId);
  const turnAt = args.evidence.turnAt;
  if (
    !session ||
    session.isTestDrive ||
    session.seedExemplar ||
    // An archived session still pages about a turn written just before it
    // was put away, never about an old one.
    (session.isArchived && (turnAt === undefined || isStale(turnAt, now))) ||
    session.isOffline
  ) {
    return null;
  }
  return {
    scholarId: session.userId,
    sessionId: args.sessionId,
    turnAt,
    dedupKey: comeOverDedupKey(args.sessionId),
    offHoursDedupKey: comeOverOffHoursDedupKey(args.sessionId),
    deepLink: withBase(siteUrl(), sessionPath(args.sessionId, session.userId)),
    message: async (institutionId) => {
      const [scholar, activity, teacher] = await Promise.all([
        ctx.db.get(session.userId),
        session.activityId ? ctx.db.get(session.activityId) : null,
        owningTeacher(ctx, session, institutionId),
      ]);
      return buildComeOverMessage({
        scholarName: scholar?.name ?? "A scholar",
        where: activity?.title ?? session.title,
        why: args.why,
        evidence: args.evidence,
        teacherSlackUserId: teacher?.slackUserId,
      });
    },
  };
}

/** A practice page links to the scholar's Math skills tab. */
async function practiceSubject(
  ctx: MutationCtx,
  args: ComeOverPracticePage,
): Promise<PageSubject | null> {
  const { scholarId, firstAttemptId, answeredAt } = args.practice;
  const scholar = await ctx.db.get(scholarId);
  if (!scholar) return null;
  return {
    scholarId,
    turnAt: answeredAt,
    dedupKey: comeOverPracticeDedupKey(firstAttemptId),
    offHoursDedupKey: comeOverPracticeOffHoursDedupKey(firstAttemptId),
    deepLink: withBase(
      siteUrl(),
      scholarPath(scholarSlug(scholar.username, scholarId), "skills"),
    ),
    message: async () =>
      buildPracticeComeOverMessage({
        scholarName: scholar.name ?? "A scholar",
        evidence: args.evidence,
      }),
  };
}

/**
 * - `posted`: a new page went out.
 * - `already_posted`: this session or sitting was paged within the last 12
 *   hours.
 * - `recorded`: outside school hours. The page is kept on the alerts table
 *   (one per session or sitting per 12 hours) and nothing posts.
 * - `skipped`: a subject nobody should be paged about (see `chatSubject`).
 * - `failed`: the alert fabric refused it.
 */
export type ComeOverPage =
  | "posted"
  | "already_posted"
  | "recorded"
  | "skipped"
  | "failed";

/**
 * Raise the come-over page for a chat session or a practice sitting. Never
 * throws. A scholar with no resolvable institution has no channel to post
 * to, so is skipped.
 */
export async function raiseComeOverAlert(
  ctx: MutationCtx,
  args: ComeOverChatPage | ComeOverPracticePage,
): Promise<ComeOverPage> {
  try {
    const now = Date.now();
    const subject =
      "practice" in args
        ? await practiceSubject(ctx, args)
        : await chatSubject(ctx, args, now);
    if (!subject) return "skipped";
    const { turnAt } = subject;
    const stale = isStale(turnAt, now);

    const since = now - DEDUP_WINDOW_MS;
    const recent = await ctx.db
      .query("alerts")
      .withIndex("by_dedup", (q) => q.eq("dedupKey", subject.dedupKey))
      .collect();
    if (recent.some((a) => a.createdAt >= since)) return "already_posted";

    const institutionId = await scholarInstitutionId(ctx, subject.scholarId);
    if (!institutionId) return "skipped";

    const { title, body } = await subject.message(institutionId);
    // Posts when the child wrote, or the read ran, inside school hours (a 7:58
    // request read at 8:03, a 2:56 request read at 3:01). A stale turn only
    // records. Without a turn time, judged by now alone.
    const inSession =
      !stale &&
      ((await schoolIsInSession(ctx, institutionId, now)) ||
        (turnAt !== undefined && (await schoolIsInSession(ctx, institutionId, turnAt))));
    const alertId = await raiseAlert(ctx, {
      kind: COME_OVER_ALERT_KIND,
      severity: "warning",
      source: "observer",
      audience: "institution",
      institutionId,
      title,
      body,
      scholarId: subject.scholarId,
      ...(subject.sessionId ? { sessionId: subject.sessionId } : {}),
      deepLink: subject.deepLink,
      ...(inSession
        ? { dedupKey: subject.dedupKey }
        : { dedupKey: subject.offHoursDedupKey, postToSlack: false }),
    });
    if (!alertId) return "failed";
    return inSession ? "posted" : "recorded";
  } catch (err) {
    console.error("raiseComeOverAlert failed (ignored):", err);
    return "failed";
  }
}

/** The observer action's entry point ("use node" can't touch the db). */
export const raise = internalMutation({
  args: {
    sessionId: v.id("sessions"),
    why: v.string(),
    quote: v.string(),
    spoken: v.optional(v.boolean()),
    turnAt: v.optional(v.number()),
  },
  returns: v.union(
    v.literal("posted"),
    v.literal("already_posted"),
    v.literal("recorded"),
    v.literal("skipped"),
    v.literal("failed"),
  ),
  handler: (ctx, args) =>
    raiseComeOverAlert(ctx, {
      sessionId: args.sessionId,
      why: args.why,
      evidence: {
        quote: args.quote,
        ...(args.spoken ? { spoken: true } : {}),
        ...(args.turnAt !== undefined ? { turnAt: args.turnAt } : {}),
      },
    }),
});
