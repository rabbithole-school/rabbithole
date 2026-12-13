import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalQuery,
  internalMutation,
  type MutationCtx,
} from "./_generated/server";
import {
  OBSERVER_DEBOUNCE_CANCEL_GRACE_MS,
  OBSERVER_UNREAD_FLUSH_MESSAGES,
  planObserverFlush,
  planObserverRun,
  type ObserverRunPlan,
  type PendingObserverRun,
} from "./lib/observerShared";
import { validTalkJudgment } from "./lib/levelEvidence";

/**
 * Save an observer analysis result.
 */
export const saveAnalysis = internalMutation({
  args: {
    /** Raw model answer for the talk judgment (TRA-515); validated here. */
    talkLevel: v.optional(v.string()),
    /** Words the scholar said or typed in the window the observer read. */
    scholarWords: v.optional(v.number()),
    sessionId: v.id("sessions"),
    topics: v.array(v.string()),
    learningIndicators: v.array(v.string()),
    concernFlags: v.array(v.string()),
    summary: v.string(),
    pulseScore: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Save the analysis record
    await ctx.db.insert("analyses", {
      sessionId: args.sessionId,
      topics: args.topics,
      learningIndicators: args.learningIndicators,
      concernFlags: args.concernFlags,
      summary: args.summary,
      ...(validTalkJudgment(args.talkLevel, args.scholarWords) ?? {}),
    });

    // Update project pulse score
    await ctx.db.patch(args.sessionId, {
      analysisSummary: args.summary,
      pulseScore: args.pulseScore,
    });
  },
});

/**
 * Record how far the observer pass that just RAISED a conversational alert had
 * read this session (`sessions.alertEvidenceThrough`; see the schema comment).
 * Called fire-only — observer.ts §6.9 invokes it solely on a pass whose
 * chat_stuck / chat_overwhelm raise succeeded, never on a quiet pass. Monotonic:
 * the watermark only ever moves forward, so an out-of-order or retried run
 * cannot re-open a window a later run already closed.
 *
 * Deliberately separate from `saveAnalysis`: the pulse write is skipped on a
 * degraded run, and alerting must not inherit that skip in either direction.
 */
export const recordAlertEvidenceThrough = internalMutation({
  args: {
    sessionId: v.id("sessions"),
    through: v.number(),
  },
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session) return;
    const current = session.alertEvidenceThrough;
    if (typeof current === "number" && current >= args.through) return;
    await ctx.db.patch(args.sessionId, { alertEvidenceThrough: args.through });
  },
});

/**
 * The session's pending observer run, read from the live scheduler rather than
 * trusted from the stamp, so a job that already started or finished is never
 * "cancelled" (Convex does not treat cancelling an executing function as a
 * safe no-op) and never mistaken for one that will still read this turn.
 */
async function readPendingObserverRun(
  ctx: MutationCtx,
  session: Doc<"sessions">,
  now: number,
): Promise<PendingObserverRun | null> {
  if (!session.observerPendingJobId) return null;
  const job = await ctx.db.system.get(session.observerPendingJobId);
  return {
    jobId: session.observerPendingJobId,
    since: session.observerPendingSince ?? now,
    state: job?.state.kind ?? "missing",
    scheduledTime: job?.scheduledTime,
    flush: session.observerPendingFlush === true,
  };
}

async function applyObserverPlan(
  ctx: MutationCtx,
  sessionId: Id<"sessions">,
  plan: ObserverRunPlan,
): Promise<void> {
  if (plan.kind === "leave") return;
  if (plan.cancelJobId) {
    await ctx.scheduler.cancel(plan.cancelJobId as Id<"_scheduled_functions">);
  }
  const jobId = await ctx.scheduler.runAt(
    plan.runAt,
    internal.observer.analyzeSession,
    { sessionId },
  );
  await ctx.db.patch(sessionId, {
    observerPendingJobId: jobId,
    observerPendingSince: plan.since,
    observerPendingFlush: plan.flush ? true : undefined,
  });
}

/**
 * Messages written since the last completed read, capped at the flush
 * threshold (only "at least that many" matters). Raw rows, so tool rows and
 * placeholders count too: at least what the transcript window will hold.
 */
async function unreadState(
  ctx: MutationCtx,
  session: Doc<"sessions">,
): Promise<{ rows: number; hasUnreadScholarTurn: boolean }> {
  // A session from before the watermark existed has none: its latest analysis
  // (written by a read that started after every turn it covers) stands in, so
  // archiving an old session does not queue a full re-read of what was read.
  const after =
    session.observerReadThrough ??
    (
      await ctx.db
        .query("analyses")
        .withIndex("by_session", (q) => q.eq("sessionId", session._id))
        .order("desc")
        .first()
    )?._creationTime ??
    0;
  const firstUnread = await ctx.db
    .query("messages")
    .withIndex("by_session", (q) =>
      q.eq("sessionId", session._id).gt("_creationTime", after),
    )
    .filter((q) => q.eq(q.field("role"), "user"))
    .first();
  if (!firstUnread) return { rows: 0, hasUnreadScholarTurn: false };
  // Count from the first unread scholar turn, not from the watermark: the
  // watermark is that turn's predecessor, so counting from it re-counts the
  // already-read tutor reply and its tool rows on every app turn.
  const rows = await ctx.db
    .query("messages")
    .withIndex("by_session", (q) =>
      q.eq("sessionId", session._id).gte("_creationTime", firstUnread._creationTime),
    )
    .take(OBSERVER_UNREAD_FLUSH_MESSAGES);
  return { rows: rows.length, hasUnreadScholarTurn: true };
}

/**
 * Quiet-stretch scheduling of the automatic observer run (constants and the
 * rule in lib/observerShared.ts). Called from `sessionHelpers.finalizeStream`
 * on every assistant turn: one pending read per session, pushed out while
 * turns keep arriving, capped at the max-wait deadline, and flushed early when
 * the unread turns would outgrow the transcript window. The decision itself is
 * the pure `planObserverRun`.
 */
export async function scheduleObserverRun(
  ctx: MutationCtx,
  session: Doc<"sessions">,
): Promise<void> {
  // The observer returns early on a test drive and never advances the read
  // watermark, so the unread count would trip a flush on every later turn.
  if (session.isTestDrive) return;
  const now = Date.now();
  const pending = await readPendingObserverRun(ctx, session, now);
  const unread = (await unreadState(ctx, session)).rows;
  await applyObserverPlan(
    ctx,
    session._id,
    planObserverRun(now, pending, unread),
  );
}

/**
 * The session ended: the activity was completed or handed in, or the session
 * was archived. Pull its queued read forward to just after the flush delay
 * instead of waiting out the quiet stretch, so the completion recap and any
 * last alert land while the scholar is still there. With nothing queued there
 * is nothing unread, and nothing is scheduled; an unread scholar turn with
 * nothing queued gets a flush read (`planObserverFlush`).
 * Idempotent: a second flush leaves the first. Never throws into the caller;
 * the quiet-stretch job still covers a failure.
 */
export async function flushObserverRun(
  ctx: MutationCtx,
  sessionId: Id<"sessions">,
): Promise<void> {
  try {
    const session = await ctx.db.get(sessionId);
    if (!session || session.isTestDrive) return;
    const now = Date.now();
    const pending = await readPendingObserverRun(ctx, session, now);
    const { hasUnreadScholarTurn } = await unreadState(ctx, session);
    await applyObserverPlan(
      ctx,
      sessionId,
      planObserverFlush(now, pending, hasUnreadScholarTurn),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[Observer] flush failed (non-fatal): ${message}`);
  }
}

/**
 * Record the newest scholar turn a pass that got a model answer had read
 * (`sessions.observerReadThrough`). Monotonic, like the alert watermark: an
 * out-of-order or retried run never moves it back.
 */
export const recordObserverReadThrough = internalMutation({
  args: { sessionId: v.id("sessions"), through: v.number() },
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session) return;
    const current = session.observerReadThrough;
    if (typeof current === "number" && current >= args.through) return;
    await ctx.db.patch(args.sessionId, { observerReadThrough: args.through });
  },
});

/**
 * The observer's first step on every run: release the session's pending
 * window. Clears the pending stamp so the next assistant turn opens a fresh
 * window, and cancels a DIFFERENT job that is still pending — the case where a
 * direct caller (`requestRecap`) ran the analysis while a queued run waited;
 * that queued run would only re-read what this one is about to. Never cancels
 * the calling job itself: the caller is `inProgress`, and only a `pending` job
 * is ever cancelled.
 */
export const beginObserverRun = internalMutation({
  args: { sessionId: v.id("sessions") },
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session) return;
    if (session.observerPendingJobId) {
      const job = await ctx.db.system.get(session.observerPendingJobId);
      // Same grace as the trigger: a job due within it may be claimed before
      // this commits, and letting it run only re-reads the same turns.
      if (
        job?.state.kind === "pending" &&
        job.scheduledTime > Date.now() + OBSERVER_DEBOUNCE_CANCEL_GRACE_MS
      ) {
        await ctx.scheduler.cancel(session.observerPendingJobId);
      }
    }
    if (
      session.observerPendingJobId !== undefined ||
      session.observerPendingSince !== undefined ||
      session.observerPendingFlush !== undefined
    ) {
      await ctx.db.patch(args.sessionId, {
        observerPendingJobId: undefined,
        observerPendingSince: undefined,
        observerPendingFlush: undefined,
      });
    }
  },
});

/**
 * Get a project (for use in actions that need the userId).
 */
export const getSession = internalQuery({
  args: { sessionId: v.id("sessions") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.sessionId);
  },
});

/**
 * Update project's analysis summary.
 */
export const updateSessionSummary = internalMutation({
  args: {
    sessionId: v.id("sessions"),
    summary: v.string(),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.sessionId, {
      analysisSummary: args.summary,
    });
  },
});
