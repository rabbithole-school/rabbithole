import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { flushObserverRun } from "../analysisHelpers";
import { fastForwardSessionCompletion } from "../lib/activityCompletionCore";
import {
  OBSERVER_DEBOUNCE_IDLE_MS as QUIET,
  OBSERVER_DEBOUNCE_MAX_WAIT_MS as MAX_WAIT,
  OBSERVER_FLUSH_DELAY_MS as FLUSH_DELAY,
  OBSERVER_TRANSCRIPT_LIMIT,
} from "../lib/observerShared";

/**
 * One observer read per quiet stretch (spike). The trigger keeps one pending
 * read per session; these tests drive it through the real mutations with fake
 * clocks and stand in for the scheduler: convex-test never fires a job on its
 * own here, so `fireDue` does what a run does to the trigger's state — it
 * releases the window (`beginObserverRun`) and records what it read
 * (`recordObserverReadThrough`). The model call itself is covered separately
 * below with a mocked SDK.
 */

const create = vi.fn();
vi.mock("@anthropic-ai/sdk", () => {
  class FakeAnthropic {
    messages = { create };
  }
  return { default: FakeAnthropic, Anthropic: FakeAnthropic };
});

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const t0 = new Date("2026-01-05T19:00:00.000Z").getTime();
const SEC = 1000;
const MIN = 60 * SEC;
/** The tutor's reply lands this long after the scholar's message. */
const REPLY = 5 * SEC;

type T = TestConvex<typeof schema>;
type Run = { at: number; flush: boolean; unread: number };

beforeEach(() => {
  create.mockReset();
  // A reply with no tool call and a non-end_turn stop: one model call, no
  // retry, nothing parsed — enough to count reads without writing records.
  create.mockResolvedValue({
    model: "fake-observer",
    content: [{ type: "text", text: "no tool call" }],
    stop_reason: "max_tokens",
    usage: { input_tokens: 1, output_tokens: 1 },
  });
});
afterEach(() => vi.useRealTimers());

async function seedSession(t: T) {
  // convex-test never lets _creationTime go backwards, so seed before t0 or
  // every message's creation time is clamped to the seed's.
  vi.setSystemTime(t0 - MIN);
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      name: "Hoku Makani",
      username: "quiet-stretch-scholar",
      role: "scholar",
    });
    const sessionId = await ctx.db.insert("sessions", {
      userId,
      title: "Fractions on a number line",
      isArchived: false,
    });
    return { userId, sessionId };
  });
}

/** One exchange: the scholar writes at `at`, the tutor's reply finalizes REPLY later. */
async function exchange(t: T, sessionId: Id<"sessions">, at: number) {
  vi.setSystemTime(at);
  await t.run((ctx) =>
    ctx.db.insert("messages", {
      sessionId,
      role: "user",
      content: "is 3/4 bigger than 2/3?",
      flagged: false,
    }),
  );
  vi.setSystemTime(at + REPLY);
  const messageId = await t.run((ctx) =>
    ctx.db.insert("messages", {
      sessionId,
      role: "assistant",
      content: "",
      flagged: false,
      streamId: `stream-${at}`,
    }),
  );
  await t.mutation(internal.sessionHelpers.finalizeStream, {
    messageId,
    sessionId,
    content: "How could you check?",
  });
}

async function observerJobs(t: T) {
  return await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) =>
      j.name.includes("observer:analyzeSession"),
    ),
  );
}

/**
 * Fire the session's pending read if it is due by `upTo`, the way a real run
 * touches the trigger's state. Returns the run, or null.
 */
async function fireDue(
  t: T,
  sessionId: Id<"sessions">,
  upTo: number,
): Promise<Run | null> {
  const due = await t.run(async (ctx) => {
    const session = await ctx.db.get(sessionId);
    if (!session?.observerPendingJobId) return null;
    const job = await ctx.db.system.get("_scheduled_functions", session.observerPendingJobId);
    if (job?.state.kind !== "pending" || job.scheduledTime > upTo) return null;
    return {
      at: job.scheduledTime,
      flush: session.observerPendingFlush === true,
      readThrough: session.observerReadThrough ?? 0,
    };
  });
  if (!due) return null;
  vi.setSystemTime(due.at);
  await t.mutation(internal.analysisHelpers.beginObserverRun, { sessionId });
  const { unread, newestScholar } = await t.run(async (ctx) => {
    const rows = await ctx.db
      .query("messages")
      .withIndex("by_session", (q) => q.eq("sessionId", sessionId))
      .collect();
    const newer = rows.filter((m) => m._creationTime > due.readThrough);
    const scholar = rows.filter((m) => m.role === "user");
    return {
      unread: newer.length,
      newestScholar: scholar.length ? scholar[scholar.length - 1]._creationTime : null,
    };
  });
  if (newestScholar !== null) {
    await t.mutation(internal.analysisHelpers.recordObserverReadThrough, {
      sessionId,
      through: newestScholar,
    });
  }
  return { at: due.at, flush: due.flush, unread };
}

/** Play a timeline of scholar message times, firing reads as they fall due. */
async function play(
  t: T,
  sessionId: Id<"sessions">,
  times: number[],
  until: number,
): Promise<Run[]> {
  const runs: Run[] = [];
  for (const at of times) {
    const run = await fireDue(t, sessionId, at);
    if (run) runs.push(run);
    await exchange(t, sessionId, at);
  }
  const last = await fireDue(t, sessionId, until);
  if (last) runs.push(last);
  return runs;
}

describe("observer cadence: one read per quiet stretch", () => {
  test("a burst, then quiet: one read five minutes after the last turn", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);

    const last = t0 + 3 * MIN;
    const runs = await play(t, sessionId, [t0, t0 + MIN, t0 + 2 * MIN, last], t0 + 2 * 60 * MIN);

    // The scholar walked away without a wrap-up: the quiet-stretch job is
    // already on the scheduler, so nothing else has to notice they left.
    expect(runs).toEqual([{ at: last + REPLY + QUIET, flush: false, unread: 8 }]);
  });

  test("nonstop chat: one read per 10 minutes, never more", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);

    // An exchange every 2 minutes for an hour never leaves a quiet stretch.
    const times = Array.from({ length: 30 }, (_, i) => t0 + i * 2 * MIN);
    const runs = await play(t, sessionId, times, t0 + 3 * 60 * MIN);

    expect(runs.map((r) => (r.at - t0) / MIN)).toEqual([
      // Window opens with the first reply (0:05) and is read at its deadline.
      (REPLY + MAX_WAIT) / MIN,
      // Each next window opens with the first reply after that read.
      (12 * MIN + REPLY + MAX_WAIT) / MIN,
      (24 * MIN + REPLY + MAX_WAIT) / MIN,
      (36 * MIN + REPLY + MAX_WAIT) / MIN,
      (48 * MIN + REPLY + MAX_WAIT) / MIN,
    ]);
    for (let i = 1; i < runs.length; i++) {
      expect(runs[i].at - runs[i - 1].at).toBeLessThanOrEqual(MAX_WAIT + 2 * MIN);
    }
    // The old 60s/180s debounce read this hour 20 times.
    expect(runs.length).toBe(5);
  });

  test("a fast talker is read before the unread turns outgrow the window", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);

    // An exchange every 20 seconds for 15 minutes: 90 messages, three times
    // the 30-row window, inside one 10-minute stretch.
    const times = Array.from({ length: 45 }, (_, i) => t0 + i * 20 * SEC);
    const runs = await play(t, sessionId, times, t0 + 60 * MIN);

    expect(runs.length).toBeGreaterThanOrEqual(3);
    expect(runs.slice(0, -1).every((r) => r.flush)).toBe(true);
    // No read ever faces more unread rows than it can see.
    for (const run of runs) {
      expect(run.unread).toBeLessThanOrEqual(OBSERVER_TRANSCRIPT_LIMIT);
    }
  });

  test("completing the activity reads now, and the closing tutor turn does not push it out", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);

    await exchange(t, sessionId, t0);
    await exchange(t, sessionId, t0 + MIN);
    const quietJob = await t.run(async (ctx) => (await ctx.db.get(sessionId))?.observerPendingJobId);

    // The tutor's completion tool fires mid-stream at 1:30; its reply
    // finalizes at 1:35.
    vi.setSystemTime(t0 + 90 * SEC);
    await t.run((ctx) => fastForwardSessionCompletion(ctx, sessionId));
    const messageId = await t.run((ctx) =>
      ctx.db.insert("messages", {
        sessionId,
        role: "assistant",
        content: "",
        flagged: false,
        streamId: "stream-closing",
      }),
    );
    vi.setSystemTime(t0 + 95 * SEC);
    await t.mutation(internal.sessionHelpers.finalizeStream, {
      messageId,
      sessionId,
      content: "You did it! Want to send it to your teacher?",
    });

    const state = await t.run(async (ctx) => {
      const session = await ctx.db.get(sessionId);
      const quiet = quietJob ? await ctx.db.system.get(quietJob) : null;
      const pending = session?.observerPendingJobId
        ? await ctx.db.system.get("_scheduled_functions", session.observerPendingJobId)
        : null;
      return {
        quietState: quiet?.state.kind,
        flush: session?.observerPendingFlush,
        dueAt: pending?.scheduledTime,
      };
    });
    expect(state).toEqual({
      quietState: "canceled",
      flush: true,
      dueAt: t0 + 90 * SEC + FLUSH_DELAY,
    });
  });

  test("a second flush leaves the first in place", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);
    await exchange(t, sessionId, t0);

    vi.setSystemTime(t0 + MIN);
    await t.run((ctx) => flushObserverRun(ctx, sessionId));
    vi.setSystemTime(t0 + MIN + 3 * SEC);
    await t.run((ctx) => flushObserverRun(ctx, sessionId));

    const jobs = await observerJobs(t);
    expect(jobs.filter((j) => j.state.kind === "canceled")).toHaveLength(1);
    const pending = jobs.filter((j) => j.state.kind === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0].scheduledTime).toBe(t0 + MIN + FLUSH_DELAY);
  });

  test("archiving a session with nothing unread schedules no read", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);
    await exchange(t, sessionId, t0);
    const run = await fireDue(t, sessionId, t0 + 60 * MIN);
    expect(run?.at).toBe(t0 + REPLY + QUIET);

    // A week later the scholar tidies up their list.
    vi.setSystemTime(t0 + 7 * 24 * 60 * MIN);
    await t.run((ctx) => flushObserverRun(ctx, sessionId));
    const pending = (await observerJobs(t)).filter(
      (j) => j.state.kind === "pending" && j.scheduledTime > t0 + 60 * MIN,
    );
    expect(pending).toHaveLength(0);
  });

  test("the read watermark only moves forward", async () => {
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);
    await t.mutation(internal.analysisHelpers.recordObserverReadThrough, {
      sessionId,
      through: t0 + MIN,
    });
    await t.mutation(internal.analysisHelpers.recordObserverReadThrough, {
      sessionId,
      through: t0,
    });
    const session = await t.run((ctx) => ctx.db.get(sessionId));
    expect(session?.observerReadThrough).toBe(t0 + MIN);
  });

  /** Insert one row at `at`; the clock moves there first. */
  async function row(
    t: T,
    sessionId: Id<"sessions">,
    role: "user" | "assistant" | "tool",
    at: number,
  ) {
    vi.setSystemTime(at);
    return await t.run((ctx) =>
      ctx.db.insert("messages", { sessionId, role, content: "x", flagged: false }),
    );
  }

  async function pendingState(t: T, sessionId: Id<"sessions">) {
    return await t.run(async (ctx) => {
      const session = await ctx.db.get(sessionId);
      const job = session?.observerPendingJobId
        ? await ctx.db.system.get("_scheduled_functions", session.observerPendingJobId)
        : null;
      return {
        flush: session?.observerPendingFlush === true,
        state: job?.state.kind,
        dueAt: job?.scheduledTime,
      };
    });
  }

  test("completing on the first turn after a quiet read still queues the prompt read", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);
    await exchange(t, sessionId, t0);
    await fireDue(t, sessionId, t0 + 30 * MIN); // the quiet read; nothing queued now

    // The scholar writes again; the tutor is still streaming when the
    // completion tool fires, so no read is queued for this turn yet.
    const later = t0 + 20 * MIN;
    await row(t, sessionId, "user", later);
    vi.setSystemTime(later + 3 * SEC);
    await t.run((ctx) => fastForwardSessionCompletion(ctx, sessionId));
    expect(await pendingState(t, sessionId)).toMatchObject({
      flush: true,
      state: "pending",
      dueAt: later + 3 * SEC + FLUSH_DELAY,
    });

    // The closing tutor turn finalizes and leaves the 15 s read in place.
    const messageId = await row(t, sessionId, "assistant", later + 8 * SEC);
    await t.mutation(internal.sessionHelpers.finalizeStream, {
      messageId,
      sessionId,
      content: "You did it!",
    });
    expect(await pendingState(t, sessionId)).toMatchObject({
      flush: true,
      dueAt: later + 3 * SEC + FLUSH_DELAY,
    });
  });

  test("ending a session with nothing unread, or no scholar turns at all, queues nothing", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);
    await row(t, sessionId, "assistant", t0); // a tutor-only transcript
    vi.setSystemTime(t0 + MIN);
    await t.run((ctx) => flushObserverRun(ctx, sessionId));
    expect(await observerJobs(t)).toHaveLength(0);
  });

  test("archiving an old session with no watermark schedules no read", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);
    await exchange(t, sessionId, t0);
    await fireDue(t, sessionId, t0 + 30 * MIN); // the read; nothing queued now
    // Read before the watermark existed: only the analysis row says so.
    vi.setSystemTime(t0 + 10 * MIN);
    await t.run(async (ctx) => {
      await ctx.db.insert("analyses", {
        sessionId,
        topics: [],
        learningIndicators: [],
        concernFlags: [],
        summary: "old read",
      });
    });
    await t.run((ctx) => ctx.db.patch(sessionId, { observerReadThrough: undefined }));
    vi.setSystemTime(t0 + 7 * 24 * 60 * MIN);
    await t.run((ctx) => flushObserverRun(ctx, sessionId));
    expect(
      (await observerJobs(t)).filter((j) => j.state.kind === "pending" && j.scheduledTime > t0 + 60 * MIN),
    ).toHaveLength(0);
  });

  test("Wrap up on an open exploration pulls an unread turn's read forward", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);
    await exchange(t, sessionId, t0);
    await fireDue(t, sessionId, t0 + 30 * MIN);
    const later = t0 + 20 * MIN;
    await row(t, sessionId, "user", later);

    vi.setSystemTime(later + 10 * SEC);
    await t.mutation(internal.sessions.finishOpenExploration, { sessionId });
    const session = await t.run((ctx) => ctx.db.get(sessionId));
    expect(session?.isArchived).toBe(true);
    expect(await pendingState(t, sessionId)).toMatchObject({
      flush: true,
      dueAt: later + 10 * SEC + FLUSH_DELAY,
    });
  });

  test("an app turn's tool rows do not count the already-read tutor reply toward the burst", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const { sessionId } = await seedSession(t);

    // First turn: 6 tool rows ride along after the scholar's message.
    let at = t0;
    await row(t, sessionId, "user", at);
    for (let i = 0; i < 6; i++) await row(t, sessionId, "tool", (at += 100));
    const first = await row(t, sessionId, "assistant", (at += 100));
    await t.mutation(internal.sessionHelpers.finalizeStream, {
      messageId: first,
      sessionId,
      content: "Built it.",
    });
    // The quiet read covers the scholar's turn; the 6 tool rows and the tutor
    // reply that followed it stay behind the watermark.
    const run = await fireDue(t, sessionId, t0 + 30 * MIN);
    expect(run).not.toBeNull();

    // Second turn: 17 tool rows. Counted from the watermark that is 26 rows
    // (a burst); counted from the first unread scholar turn it is 19.
    at = t0 + 10 * MIN;
    await row(t, sessionId, "user", at);
    for (let i = 0; i < 17; i++) await row(t, sessionId, "tool", (at += 100));
    const second = await row(t, sessionId, "assistant", (at += 100));
    await t.mutation(internal.sessionHelpers.finalizeStream, {
      messageId: second,
      sessionId,
      content: "Changed it.",
    });
    const state = await pendingState(t, sessionId);
    expect(state.flush).toBe(false);
    expect(state.dueAt).toBe(at + QUIET);
  });

});

describe("observer.analyzeSession never re-reads what it already read", () => {
  async function seedConversation(t: T) {
    const { sessionId } = await seedSession(t);
    for (const [i, role] of (["user", "assistant", "user", "assistant"] as const).entries()) {
      vi.setSystemTime(t0 + i * 30 * SEC);
      await t.run((ctx) =>
        ctx.db.insert("messages", {
          sessionId,
          role,
          content: role === "user" ? "i think 3/4 is bigger" : "How do you know?",
          flagged: false,
        }),
      );
    }
    // A completed read covered both scholar turns (the second is at 1:00).
    await t.run((ctx) => ctx.db.patch(sessionId, { observerReadThrough: t0 + 60 * SEC }));
    return sessionId;
  }

  test("nothing new from the scholar → no model call", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const sessionId = await seedConversation(t);

    await t.action(internal.observer.analyzeSession, { sessionId });
    expect(create).not.toHaveBeenCalled();
  });

  test("the scholar's own Wrap up forces a read anyway", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const sessionId = await seedConversation(t);

    await t.action(internal.observer.analyzeSession, { sessionId, force: true });
    expect(create).toHaveBeenCalledTimes(1);
  });

  test("a new scholar turn is read", async () => {
    vi.useFakeTimers();
    const t = convexTest(schema, modules);
    const sessionId = await seedConversation(t);
    vi.setSystemTime(t0 + 5 * MIN);
    await t.run((ctx) =>
      ctx.db.insert("messages", {
        sessionId,
        role: "user",
        content: "oh wait, 2/3 is closer to 1",
        flagged: false,
      }),
    );

    await t.action(internal.observer.analyzeSession, { sessionId });
    expect(create).toHaveBeenCalledTimes(1);
  });
});
