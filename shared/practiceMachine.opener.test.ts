import { describe, expect, it, vi } from "vitest";

import {
  breakerCommandId,
  breakerRecoveryNeeded,
  openerAwaitingFresh,
  newPracticeState,
  openerHydrationEvent,
  MAX_DECLINED_OPENERS,
  persistentOpenerStopTarget,
  practiceReduce,
  submitCommandId,
  type PersistentOpenerEpisode,
  type PracticeCommand,
  type PracticeEvent,
  type PracticeState,
} from "./practiceMachine";
import {
  breakerControls,
  handoffTurnOutcome,
  newBreakerFlow,
  persistentChatFreshOffered,
  breakerChatEndsOnReply,
  breakerCloseLine,
  persistentChatFreshDisabled,
  HANDOFF_FETCH_TIMEOUT_MS,
  withAbortTimeout,
  PERSISTENT_FRESH_QUEUED_CLOSE,
  persistentOpenerArg,
  type BreakerFlow,
} from "./practiceLoop";
import { recordedBreakerLifecycleOperations } from "./practiceLifecycleRetry";
import {
  breakerFlowFromLifecycle,
  type BreakerFullLifecycle,
} from "../convex/lib/practice/spiralBreaker";
import type { OutboxAnswer } from "./practiceOutboxContract";

// ─────────────────────────────────────────────────────────────────────────
// The persistent-skill opener (`practiceSession.opener`, breaker entry
// "persistent") through the shared machine: loaded as the run's only item,
// worked step then tutor always, one fresh problem, then "Keep practicing".
// The three-miss step-in's own vectors live in practiceMachine.test.ts and are
// unchanged; every opener branch is keyed on `entry`.
// ─────────────────────────────────────────────────────────────────────────

const SCHOLAR = "scholar-1";
const TRIGGER = "attempt-opener";
const TRIGGER_ITEM = "count_to_10#1000";
const FRESH_ITEM = "count_to_10#2000";
const INPUTS = "inputs-a";

const kinds = (commands: readonly PracticeCommand[]) => commands.map((c) => c.kind);

function episode(over: Partial<PersistentOpenerEpisode> = {}): PersistentOpenerEpisode {
  return {
    entry: "persistent",
    triggerAttemptId: TRIGGER,
    triggerItemId: TRIGGER_ITEM,
    triggerNodeKey: "count_to_10",
    domain: "whole-number-arithmetic",
    missStreak: 0,
    flow: newBreakerFlow("opening"),
    confirmedLifecycle: [],
    ...over,
  };
}

/** Fold events, collecting every command. */
function run(state: PracticeState, events: readonly PracticeEvent[]) {
  let current = state;
  const commands: PracticeCommand[] = [];
  for (const event of events) {
    const step = practiceReduce(current, event);
    current = step.state;
    commands.push(...step.commands);
  }
  return { state: current, commands };
}

/** The host's load of an opener response: `run:loaded` with the trigger item
 *  as the only item, then the opener's `hydrate:breaker`. */
function loadOpener(over: Partial<PersistentOpenerEpisode> = {}) {
  const fresh = newPracticeState({ scholarId: SCHOLAR, itemCount: 0, itemId: null });
  const requested = practiceReduce(fresh, { type: "run:inputsChanged", inputKey: INPUTS });
  const load = requested.commands[0]!;
  expect(load.kind).toBe("loadRun");
  return run(requested.state, [
    {
      type: "run:loaded",
      id: load.id,
      itemCount: 1,
      itemId: TRIGGER_ITEM,
      scopeKey: "scope-a",
      dayKey: "2026-11-22",
    },
    openerHydrationEvent(episode(over), INPUTS),
  ]);
}

/** Acknowledge the lifecycle write at the head of the queue. */
function ack(state: PracticeState, operation: string) {
  return practiceReduce(state, {
    type: "server:lifecycleRecorded",
    id: `breaker:${TRIGGER}:${operation}`,
  });
}

function entry(over: Partial<OutboxAnswer> = {}): OutboxAnswer {
  return {
    clientEventId: "evt-fresh",
    itemId: FRESH_ITEM,
    answer: "7",
    record: true,
    skillLabel: "Counting",
    queuedAt: 1_000,
    ...over,
  };
}

/** Rung shown and completed, tutor opened and ended: the fresh problem is due. */
function throughTheTutor() {
  const loaded = loadOpener();
  const shown = run(loaded.state, [
    {
      type: "server:hintServed",
      id: breakerCommandId(TRIGGER, "repairServe"),
      stepIndex: 0,
      hasMore: true,
      rungKind: "completion",
    },
  ]);
  const completed = run(ack(shown.state, "repairShown").state, [
    { type: "ui:breakerRepairCompleted" },
  ]);
  const coachQueued = ack(completed.state, "repairCompleted");
  const opened = run(coachQueued.state, [
    { type: "server:coachOpened", id: breakerCommandId(TRIGGER, "coachEscalated") },
  ]);
  const recorded = ack(opened.state, "coachEscalated");
  const ended = practiceReduce(recorded.state, { type: "lane:coachEnded" });
  return { coachQueued, opened, ended };
}

function gradeFresh(state: PracticeState, correct: boolean) {
  const served = practiceReduce(state, {
    type: "server:breakerFreshServed",
    id: breakerCommandId(TRIGGER, "fresh"),
    itemId: FRESH_ITEM,
  });
  const e = entry();
  return run(served.state, [
    { type: "ui:submit", answer: e.answer, clientEventId: e.clientEventId, entry: e },
    {
      type: "server:submitSucceeded",
      id: submitCommandId(e.clientEventId),
      result: { correct, breakerRecoveryVerified: correct },
    },
  ]);
}

describe("persistent opener — load", () => {
  it("owns the screen from the load: the trigger item is the run, the rung is asked for", () => {
    const { state, commands } = loadOpener();
    expect(state.breaker?.entry).toBe("persistent");
    expect(state.breaker?.triggerItemId).toBe(TRIGGER_ITEM);
    expect(state.breaker?.runKey).toBe(INPUTS);
    expect(state.run.itemCount).toBe(1);
    expect(state.item.itemId).toBe(TRIGGER_ITEM);
    expect(kinds(commands)).toEqual(["serveHintRung"]);
  });

  it("is kept when activeBreakerEpisode reports nothing", () => {
    const { state } = loadOpener();
    const step = run(state, [
      { type: "hydrate:noBreakerForRun" },
      { type: "run:inputsChanged", inputKey: INPUTS },
    ]);
    expect(step.state.breaker?.entry).toBe("persistent");
    expect(step.commands).toEqual([]);
  });
});

describe("persistent opener — the worked step, then the tutor always", () => {
  it("opens the tutor after the rung completes, recording coach_escalated through launchCoach", () => {
    const { coachQueued } = throughTheTutor();
    const launch = coachQueued.commands.find((c) => c.kind === "launchCoach");
    expect(launch).toMatchObject({ kind: "launchCoach", entry: "persistent" });
    // Nothing but the launch: no fresh problem while the tutor has not run.
    expect(kinds(coachQueued.commands)).toEqual(["launchCoach"]);
  });

  it("with no rung, goes straight to the tutor after recording that there was none", () => {
    const { state } = loadOpener();
    const unavailable = practiceReduce(state, {
      type: "server:hintUnavailable",
      id: breakerCommandId(TRIGGER, "repairServe"),
    });
    expect(unavailable.commands).toMatchObject([
      { kind: "recordBreakerLifecycle", operation: "repairUnavailable" },
    ]);
    const next = ack(unavailable.state, "repairUnavailable");
    expect(next.commands).toMatchObject([{ kind: "launchCoach", entry: "persistent" }]);
  });

  it("the chat opens only once coach_escalated's launch has run, and the fresh problem waits for it to end", () => {
    const { opened, ended } = throughTheTutor();
    expect(opened.state.lane).toBe("handoff");
    expect(kinds(opened.commands)).not.toContain("serveBreakerFresh");
    expect(kinds(ended.commands)).toEqual(["serveBreakerFresh"]);
  });

  it("never offers an easy way out", () => {
    const { state } = loadOpener();
    const step = practiceReduce(state, { type: "ui:breakerEasyFinish" });
    expect(step.state).toBe(state);
    expect(step.commands).toEqual([]);
  });
});

describe("persistent opener — after the fresh problem", () => {
  for (const correct of [true, false]) {
    it(`${correct ? "right" : "not yet"}: no resume snapshot, no outcome row, then Keep practicing reloads`, () => {
      const { ended } = throughTheTutor();
      const graded = gradeFresh(ended.state, correct);
      expect(graded.state.breaker?.flow.fresh?.correct).toBe(correct);
      expect(kinds(graded.commands)).not.toContain("saveResume");
      const closed = practiceReduce(graded.state, { type: "ui:breakerClose" });
      expect(closed.state.breaker?.flow.stage).toBe("close");
      expect(kinds(closed.commands)).not.toContain("recordBreakerOutcome");
      const cont = practiceReduce(closed.state, { type: "ui:breakerContinue" });
      expect(cont.state.breaker).toBeNull();
      expect(cont.commands).toMatchObject([
        { kind: "loadRun", inputKey: INPUTS, forceFresh: true },
      ]);
    });
  }

  it("an unavailable fresh problem closes the opener and loads the run", () => {
    const { ended } = throughTheTutor();
    const step = practiceReduce(ended.state, {
      type: "server:breakerFreshUnavailable",
      id: breakerCommandId(TRIGGER, "fresh"),
    });
    expect(step.state.breaker).toBeNull();
    expect(kinds(step.commands)).toEqual(["loadRun"]);
  });

  it("Keep practicing does nothing before the close", () => {
    const { state } = loadOpener();
    expect(practiceReduce(state, { type: "ui:breakerContinue" }).state).toBe(state);
  });
});

describe("persistent opener — stopping", () => {
  it("before anything was sent, leaving sends nothing", () => {
    const { state } = loadOpener();
    expect(persistentOpenerStopTarget(state)).toBeNull();
    const step = practiceReduce(state, { type: "ui:breakerStop" });
    expect(step.state.breaker).toBeNull();
    expect(kinds(step.commands)).toEqual(["loadRun"]);
  });

  it("after it started (a tutor error, or leaving), records stopped then loads the run", () => {
    const { opened } = throughTheTutor();
    expect(persistentOpenerStopTarget(opened.state)).toBe(TRIGGER);
    const step = practiceReduce(opened.state, { type: "ui:breakerStop" });
    expect(step.state.breaker).toBeNull();
    expect(step.state.lane).toBeNull();
    expect(step.commands).toMatchObject([
      { kind: "recordBreakerLifecycle", operation: "stopped", triggerAttemptId: TRIGGER },
      { kind: "loadRun", forceFresh: true },
    ]);
  });

  it("once the fresh problem is graded there is nothing to stop", () => {
    const { ended } = throughTheTutor();
    expect(persistentOpenerStopTarget(gradeFresh(ended.state, false).state)).toBeNull();
  });

  it("another run's inputs drop the opener without stopping it, then that run loads", () => {
    // Inputs change without the scholar too (a teacher's standing pin, a math
    // plan), and a stop would end the opener for good; unfinished, it comes
    // back on the next load of a run that can carry it.
    const { opened } = throughTheTutor();
    const step = practiceReduce(opened.state, { type: "run:inputsChanged", inputKey: "inputs-b" });
    expect(step.state.breaker).toBeNull();
    expect(step.state.lane).toBeNull();
    expect(step.commands).toMatchObject([{ kind: "loadRun", inputKey: "inputs-b" }]);
    expect(kinds(step.commands)).not.toContain("recordBreakerLifecycle");
    // The next load of a run that carries it hydrates it again.
    const loadId = step.commands[0]!.id;
    const back = run(step.state, [
      {
        type: "run:loaded",
        id: loadId,
        itemCount: 1,
        itemId: TRIGGER_ITEM,
        scopeKey: "scope-b",
        dayKey: "2026-11-22",
      },
      openerHydrationEvent(
        episode({ flow: { stage: "coach", repair: "done", coachUsed: true } }),
        "inputs-b",
      ),
    ]);
    expect(back.state.breaker?.entry).toBe("persistent");
  });

  it("ui:breakerStop never touches a step-in", () => {
    const state = practiceReduce(
      newPracticeState({ scholarId: SCHOLAR, itemCount: 6, itemId: "item-1" }),
      {
        type: "hydrate:breaker",
        episode: {
          triggerAttemptId: "attempt-step-in",
          triggerItemId: "item-1",
          triggerNodeKey: "n",
          domain: "whole-number-arithmetic",
          missStreak: 3,
          flow: newBreakerFlow("opening"),
          repairStepIndex: null,
          freshItemId: null,
          easyItemId: null,
        },
      },
    ).state;
    expect(practiceReduce(state, { type: "ui:breakerStop" }).state).toBe(state);
    expect(practiceReduce(state, { type: "ui:breakerContinue" }).state).toBe(state);
    expect(persistentOpenerStopTarget(state)).toBeNull();
  });
});

// ── Review follow-up: never a card with no way forward ─────────────────────


describe("persistent opener — every state the server can restore has a way forward", () => {
  // Built from what the server can actually hand back, not from a list of
  // flows: each row is a lifecycle an opener under way can hold (an opener
  // with a fresh result or a stop is done and never served again), projected
  // by the server's own `breakerFlowFromLifecycle` and
  // `recordedBreakerLifecycleOperations`, with every `repairStepIndex` the
  // reveal lookup can produce for it (null whenever no reveal is found).
  const sequences: (keyof BreakerFullLifecycle)[][] = [
    ["repairShownAt", "repairStartedAt", "repairCompletedAt", "coachEscalatedAt", "freshItemId"],
    ["repairShownAt", "repairCompletedAt", "coachEscalatedAt", "freshItemId"],
    ["repairUnavailableAt", "coachEscalatedAt", "freshItemId"],
    ["coachEscalatedAt", "freshItemId"],
  ];
  const lifecycles = new Map<string, BreakerFullLifecycle>();
  for (const sequence of sequences) {
    for (let length = 0; length <= sequence.length; length += 1) {
      const lifecycle: BreakerFullLifecycle = {
        version: 2,
        triggerNodeKey: "count_to_10",
        triggeredAt: 1,
      } as BreakerFullLifecycle;
      for (const field of sequence.slice(0, length)) {
        (lifecycle as Record<string, unknown>)[field] =
          field === "freshItemId" ? FRESH_ITEM : 2;
      }
      lifecycles.set(sequence.slice(0, length).join("+") || "pending", lifecycle);
    }
  }
  const rows = [...lifecycles].flatMap(([name, lifecycle]) =>
    (lifecycle.repairShownAt !== undefined ? [null, 0] : [null]).map((index) => ({
      name: `${name}, step ${index ?? "none"}`,
      lifecycle,
      index,
    })),
  );

  for (const row of rows) {
    it(row.name, () => {
      const flow = breakerFlowFromLifecycle(row.lifecycle);
      const { state, commands } = loadOpener({
        flow,
        confirmedLifecycle: recordedBreakerLifecycleOperations(row.lifecycle),
        ...(row.index !== null ? { repairStepIndex: row.index } : {}),
        ...(row.lifecycle.freshItemId ? { freshItemId: row.lifecycle.freshItemId } : {}),
      });
      const automatic = commands.some((c) =>
        [
          "serveHintRung",
          "launchCoach",
          "recordBreakerLifecycle",
          "serveBreakerFresh",
          "openHandoff",
        ].includes(c.kind),
      );
      const controls = breakerControls(state.breaker!.flow, true, "persistent");
      // "Check this step" is a way forward only with a step on screen or asked for.
      const stepThere = commands.some((c) => c.kind === "serveHintRung");
      const control =
        (controls.primary !== null && (controls.primary !== "checkStep" || stepThere)) ||
        controls.peers.length > 0;
      expect(automatic || control).toBe(true);
    });
  }
});

describe("persistent opener — restored on its step with no step to show", () => {
  const restored = () =>
    loadOpener({
      flow: { stage: "repair", repair: "open", coachUsed: false },
      confirmedLifecycle: ["repairShown"],
    });

  it("asks for the step again instead of a card with no step", () => {
    const { state, commands } = restored();
    expect(state.breaker!.flow.repair).toBe("opening");
    expect(commands).toContainEqual(
      expect.objectContaining({
        kind: "serveHintRung",
        id: breakerCommandId(TRIGGER, "repairServe"),
        itemId: TRIGGER_ITEM,
        stepIndex: 0,
      }),
    );
  });

  it("shows the step it gets back, without recording repair_shown twice", () => {
    const served = practiceReduce(restored().state, {
      type: "server:hintServed",
      id: breakerCommandId(TRIGGER, "repairServe"),
      stepIndex: 0,
      hasMore: true,
      rungKind: "completion",
    });
    expect(served.state.breaker!.flow.repair).toBe("open");
    expect(served.state.hint).toMatchObject({ itemId: TRIGGER_ITEM, open: true });
    expect(kinds(served.commands)).not.toContain("recordBreakerLifecycle");
  });

  it("with no step to give, goes on to the tutor", () => {
    const none = practiceReduce(restored().state, {
      type: "server:hintUnavailable",
      id: breakerCommandId(TRIGGER, "repairServe"),
    });
    expect(none.commands).toContainEqual(
      expect.objectContaining({ kind: "recordBreakerLifecycle", operation: "repairUnavailable" }),
    );
    const next = ack(none.state, "repairUnavailable");
    expect(next.commands).toContainEqual(
      expect.objectContaining({ kind: "launchCoach", entry: "persistent" }),
    );
  });

  it("a restored step index is still restored as before", () => {
    const { commands } = loadOpener({
      flow: { stage: "repair", repair: "open", coachUsed: false },
      confirmedLifecycle: ["repairShown"],
      repairStepIndex: 1,
    });
    expect(commands).toContainEqual(
      expect.objectContaining({
        kind: "serveHintRung",
        id: breakerCommandId(TRIGGER, "repairRestore"),
        stepIndex: 1,
      }),
    );
  });
});

describe("persistent opener — restored inside its tutor chat", () => {
  const coach: BreakerFlow = { stage: "coach", repair: "done", coachUsed: true };

  it("reopens the chat with the opener line and holds the fresh problem", () => {
    const { state, commands } = loadOpener({
      flow: coach,
      confirmedLifecycle: ["repairShown", "repairStarted", "repairCompleted", "coachEscalated"],
    });
    expect(state.lane).toBe("handoff");
    expect(commands).toContainEqual(
      expect.objectContaining({ kind: "openHandoff", entryMode: "persistent" }),
    );
    expect(kinds(commands)).not.toContain("serveBreakerFresh");
    expect(kinds(commands)).not.toContain("launchCoach");
    const ended = practiceReduce(state, { type: "lane:coachEnded" });
    expect(kinds(ended.commands)).toContain("serveBreakerFresh");
  });

  it("the three-miss step-in on the same reload is unchanged: straight to the fresh problem", () => {
    const fresh = newPracticeState({ scholarId: SCHOLAR, itemCount: 0, itemId: null });
    const { state, commands } = practiceReduce(fresh, {
      type: "hydrate:breaker",
      inputKey: INPUTS,
      episode: {
        triggerAttemptId: "attempt-step-in",
        triggerItemId: "item-1",
        triggerNodeKey: "n",
        domain: "whole-number-arithmetic",
        missStreak: 3,
        flow: coach,
        repairStepIndex: null,
        freshItemId: null,
        easyItemId: null,
        confirmedLifecycle: ["repairShown", "coachEscalated"],
      },
    });
    expect(state.lane).toBeNull();
    expect(kinds(commands)).toContain("serveBreakerFresh");
    expect(kinds(commands)).not.toContain("openHandoff");
  });
});

describe("the easy way out under a breaker's fresh item", () => {
  const freshFlow: BreakerFlow = { stage: "fresh", repair: "done", coachUsed: true };
  it("is offered under the step-in's fresh item until it is answered right", () => {
    expect(breakerControls(freshFlow).peers).toContain("easyFinish");
    expect(
      breakerControls({ ...freshFlow, fresh: { correct: false, assisted: false, verified: true } })
        .peers,
    ).toContain("easyFinish");
    expect(
      breakerControls({ ...freshFlow, fresh: { correct: true, assisted: false, verified: true } }),
    ).toEqual({ primary: null, peers: [] });
  });
  it("is never offered under the opener's", () => {
    expect(breakerControls(freshFlow, true, "persistent")).toEqual({ primary: null, peers: [] });
  });
});

describe("handoffTurnOutcome — what one tutor response means", () => {
  it("the server's failure body is an error even though it says ended", () => {
    const body = JSON.parse('{"error":"Something hiccuped — give it another go →","ended":true}');
    expect(handoffTurnOutcome(body)).toEqual({
      kind: "error",
      error: "Something hiccuped — give it another go →",
    });
  });
  it("a reply is a turn, ended or not", () => {
    expect(handoffTurnOutcome({ reply: "What do you notice?", ended: false })).toEqual({
      kind: "reply",
      reply: "What do you notice?",
      ended: false,
      error: null,
    });
    expect(handoffTurnOutcome({ reply: "Go try one.", ended: true }).kind).toBe("reply");
  });
  it("a body with neither gets the generic error line", () => {
    expect(handoffTurnOutcome({})).toEqual({ kind: "error", error: "Something hiccuped — try again." });
  });
});

describe("persistent opener — a coach_escalated write that fails", () => {
  function failedLaunch() {
    const { state } = loadOpener();
    const unavailable = practiceReduce(state, {
      type: "server:hintUnavailable",
      id: breakerCommandId(TRIGGER, "repairServe"),
    });
    const launched = ack(unavailable.state, "repairUnavailable");
    expect(launched.commands).toMatchObject([{ kind: "launchCoach", entry: "persistent" }]);
    return practiceReduce(launched.state, {
      type: "server:lifecycleFailed",
      id: breakerCommandId(TRIGGER, "coachEscalated"),
    }).state;
  }

  it("leaves a recoverable step (the card's Try again) and no open chat", () => {
    const state = failedLaunch();
    expect(state.breaker?.lifecycle.pending[0]).toMatchObject({
      operation: "coachEscalated",
      status: "recoverable",
    });
    expect(state.lane).toBeNull();
  });

  it("Try again re-runs the launch, which opens the tutor on success", () => {
    const retried = practiceReduce(failedLaunch(), { type: "ui:retryBreakerLifecycle" });
    expect(retried.commands).toMatchObject([{ kind: "launchCoach", entry: "persistent" }]);
  });

  it("Keep practicing from there leaves the opener into the day's practice", () => {
    const state = failedLaunch();
    expect(persistentOpenerStopTarget(state)).toBe(TRIGGER);
    const step = practiceReduce(state, { type: "ui:breakerStop" });
    expect(step.state.breaker).toBeNull();
    expect(step.commands).toMatchObject([
      { kind: "recordBreakerLifecycle", operation: "stopped" },
      { kind: "loadRun", forceFresh: true },
    ]);
  });
});

describe("persistentOpenerArg — one rule for both clients", () => {
  it("is sent only on the scholar's own ordinary run", () => {
    expect(persistentOpenerArg({ rehearse: false, scoped: false, stretch: false })).toEqual({
      persistentOpener: true,
    });
    for (const run of [
      { rehearse: true, scoped: false, stretch: false },
      { rehearse: false, scoped: true, stretch: false },
      { rehearse: false, scoped: false, stretch: true },
    ]) {
      expect(persistentOpenerArg({ ...run, declinedTriggerIds: ["a"] })).toEqual({});
    }
  });

  it("names the openers left on this mount, and only when there are any", () => {
    expect(
      persistentOpenerArg({ rehearse: false, scoped: false, stretch: false, declinedTriggerIds: [] }),
    ).toEqual({ persistentOpener: true });
    expect(
      persistentOpenerArg({ rehearse: false, scoped: false, stretch: false, declinedTriggerIds: ["a", "b"] }),
    ).toEqual({ persistentOpener: true, declinedOpenerTriggerIds: ["a", "b"] });
  });
});

describe("persistentChatFreshOffered — the opener's tutor before its fresh problem", () => {
  const tutor = { role: "assistant", content: "This one was tricky last time." };
  it("is hidden while the chat holds only the tutor's opening line", () => {
    expect(persistentChatFreshOffered({ messages: [tutor], error: null })).toBe(false);
    expect(persistentChatFreshOffered({ messages: [], error: null })).toBe(false);
  });
  it("shows once the scholar has sent a message in this chat", () => {
    expect(
      persistentChatFreshOffered({ messages: [tutor, { role: "user", content: "49 × 6?" }], error: null }),
    ).toBe(true);
  });
  it("shows at once on an error line, so a tutor outage never traps anyone", () => {
    expect(persistentChatFreshOffered({ messages: [tutor], error: "Couldn't reach the tutor — check your connection." })).toBe(true);
  });
});

describe("breakerChatEndsOnReply — the last tutor reply", () => {
  it("the step-in's chat ends at once; the opener's waits for the scholar", () => {
    expect(breakerChatEndsOnReply("spiral")).toBe(true);
    expect(breakerChatEndsOnReply("persistent")).toBe(false);
    expect(breakerChatEndsOnReply(undefined)).toBe(false);
  });
});

describe("persistent opener — a load that is no longer current", () => {
  // Load A is replaced while in flight by load B (a reload re-requests the
  // run under a new command id; the reducer only accepts the current id).
  // A's response must install nothing (no opener, no lifecycle); B's wins.
  // Before the fix the host dispatched A's opener as a separate hydration
  // after A's rejected `run:loaded`, which installed it anyway.
  function aThenB() {
    const fresh = newPracticeState({ scholarId: SCHOLAR, itemCount: 0, itemId: null });
    const a = practiceReduce(fresh, { type: "run:inputsChanged", inputKey: "inputs-a" });
    const loadA = a.commands.find((c) => c.kind === "loadRun")!;
    const b = practiceReduce(a.state, { type: "run:reloadRequested" });
    const loadB = b.commands.find((c) => c.kind === "loadRun")!;
    expect(loadB.id).not.toBe(loadA.id);
    return { state: b.state, loadA, loadB };
  }
  const loaded = (id: string, itemId: string, opener?: PersistentOpenerEpisode) =>
    ({
      type: "run:loaded",
      id,
      itemCount: 1,
      itemId,
      scopeKey: "scope",
      dayKey: "2026-11-22",
      ...(opener ? { opener } : {}),
    }) as PracticeEvent;

  it("A's response with an opener installs nothing; B's run loads", () => {
    const { state, loadA, loadB } = aThenB();
    const stale = practiceReduce(state, loaded(loadA.id, TRIGGER_ITEM, episode()));
    expect(stale.state).toBe(state);
    expect(stale.commands).toEqual([]);
    const current = practiceReduce(stale.state, loaded(loadB.id, "item-b"));
    expect(current.state.breaker).toBeNull();
    expect(current.state.run.pendingLoad).toBeNull();
    expect(current.state.run.inputKey).toBe("inputs-a");
    expect(current.state.item.itemId).toBe("item-b");
    expect(kinds(current.commands)).not.toContain("recordBreakerLifecycle");
    expect(kinds(current.commands)).not.toContain("serveHintRung");
  });

  it("B's response carries the opener: it is installed for B", () => {
    const { state, loadA, loadB } = aThenB();
    const stale = practiceReduce(state, loaded(loadA.id, "item-a"));
    expect(stale.state).toBe(state);
    const current = practiceReduce(stale.state, loaded(loadB.id, TRIGGER_ITEM, episode()));
    expect(current.state.breaker).toMatchObject({ entry: "persistent", runKey: "inputs-a" });
    expect(current.state.run.pendingLoad).toBeNull();
    expect(current.commands).toContainEqual(
      expect.objectContaining({ kind: "serveHintRung", itemId: TRIGGER_ITEM }),
    );
  });
});

// ── Review round: a leave that holds, failed requests, offline answers ─────

/** A loadRun command from a transition, or undefined. */
const loadOf = (commands: readonly PracticeCommand[]) =>
  commands.find((c) => c.kind === "loadRun") as
    | Extract<PracticeCommand, { kind: "loadRun" }>
    | undefined;

/** The opener shown with no step, whose FIRST write (repair_unavailable)
 *  failed after its retries: the card's Try again / Keep practicing. */
function firstWriteFailed() {
  const { state } = loadOpener();
  const unavailable = practiceReduce(state, {
    type: "server:hintUnavailable",
    id: breakerCommandId(TRIGGER, "repairServe"),
  });
  expect(unavailable.commands).toContainEqual(
    expect.objectContaining({ kind: "recordBreakerLifecycle", operation: "repairUnavailable" }),
  );
  return practiceReduce(unavailable.state, {
    type: "server:lifecycleFailed",
    id: breakerCommandId(TRIGGER, "repairUnavailable"),
  }).state;
}

/** A `run:loaded` answering the pending load in `commands`. */
function answerLoad(
  state: PracticeState,
  commands: readonly PracticeCommand[],
  dayKey = "2026-11-22",
) {
  return practiceReduce(state, {
    type: "run:loaded",
    id: loadOf(commands)!.id,
    itemCount: 3,
    itemId: "item-1",
    scopeKey: "scope-a",
    dayKey,
  });
}

describe("persistent opener — a left opener is excluded for the life of the mount", () => {
  it("records stopped and reloads excluding that opener", () => {
    const failed = firstWriteFailed();
    expect(breakerRecoveryNeeded(failed)).toBe(true);
    const left = practiceReduce(failed, { type: "ui:breakerStop" });
    expect(left.state.breaker).toBeNull();
    expect(left.commands).toContainEqual(
      expect.objectContaining({ kind: "recordBreakerLifecycle", operation: "stopped" }),
    );
    expect(loadOf(left.commands)).toMatchObject({ declinedOpenerIds: [TRIGGER], inputKey: INPUTS });
  });

  it("switching domain and back keeps the exclusion (the stop may never land)", () => {
    const left = practiceReduce(firstWriteFailed(), { type: "ui:breakerStop" });
    const first = answerLoad(left.state, left.commands);
    const other = practiceReduce(first.state, { type: "run:inputsChanged", inputKey: "fractions|" });
    expect(loadOf(other.commands)?.declinedOpenerIds).toEqual([TRIGGER]);
    const onOther = answerLoad(other.state, other.commands);
    const back = practiceReduce(onOther.state, { type: "run:inputsChanged", inputKey: INPUTS });
    expect(loadOf(back.commands)?.declinedOpenerIds).toEqual([TRIGGER]);
  });

  it("a new day's first load still excludes it, and a different opener it brings runs", () => {
    const left = practiceReduce(firstWriteFailed(), { type: "ui:breakerStop" });
    const dayOne = answerLoad(left.state, left.commands, "2026-11-22");
    const next = practiceReduce(dayOne.state, { type: "run:reloadRequested" });
    // The first load of the next day, on the same mount, names it.
    expect(loadOf(next.commands)?.declinedOpenerIds).toEqual([TRIGGER]);
    const other = "attempt-other-opener";
    const loaded = run(next.state, [
      {
        type: "run:loaded",
        id: loadOf(next.commands)!.id,
        itemCount: 1,
        itemId: "add_within_10#3000",
        scopeKey: "scope-a",
        dayKey: "2026-11-23",
      },
      openerHydrationEvent(
        episode({ triggerAttemptId: other, triggerItemId: "add_within_10#3000", triggerNodeKey: "add_within_10" }),
        INPUTS,
      ),
    ]);
    expect(loaded.state.breaker?.triggerAttemptId).toBe(other);
    // Leaving that one too excludes both; every later load names both.
    const leftOther = practiceReduce(loaded.state, { type: "ui:breakerStop" });
    expect(loadOf(leftOther.commands)?.declinedOpenerIds).toEqual([TRIGGER, other]);
    const after = answerLoad(leftOther.state, leftOther.commands, "2026-11-23");
    const again = practiceReduce(after.state, { type: "run:reloadRequested" });
    expect(loadOf(again.commands)?.declinedOpenerIds).toEqual([TRIGGER, other]);
  });

  it("the set is bounded, newest kept", () => {
    let state = firstWriteFailed();
    let commands: readonly PracticeCommand[] = [];
    for (let n = 0; n < 12; n += 1) {
      const id = `attempt-${n}`;
      const loaded = run(state, [
        ...(commands.length > 0
          ? [{
              type: "run:loaded" as const,
              id: loadOf(commands)!.id,
              itemCount: 1,
              itemId: TRIGGER_ITEM,
              scopeKey: "scope-a",
              dayKey: "2026-11-22",
            }]
          : []),
        openerHydrationEvent(episode({ triggerAttemptId: id }), INPUTS),
      ]);
      const left = practiceReduce(loaded.state, { type: "ui:breakerStop" });
      state = left.state;
      commands = left.commands;
    }
    const ids = loadOf(commands)?.declinedOpenerIds ?? [];
    expect(ids).toHaveLength(MAX_DECLINED_OPENERS);
    expect(ids.at(-1)).toBe("attempt-11");
    expect(ids).not.toContain("attempt-0");
  });

  it("a failed write's late success after the scholar left changes nothing", () => {
    const left = practiceReduce(firstWriteFailed(), { type: "ui:breakerStop" });
    const late = practiceReduce(left.state, {
      type: "server:lifecycleRecorded",
      id: breakerCommandId(TRIGGER, "repairUnavailable"),
    });
    expect(late.state).toBe(left.state);
    expect(late.commands).toEqual([]);
  });

  it("Continue after a graded fresh answer excludes nothing (the server marks it done); nor does a run switch", () => {
    const { ended } = throughTheTutor();
    const graded = gradeFresh(ended.state, true);
    const closed = practiceReduce(graded.state, { type: "ui:breakerClose" });
    const kept = practiceReduce(closed.state, { type: "ui:breakerContinue" });
    expect(loadOf(kept.commands)).toBeDefined();
    expect(loadOf(kept.commands)?.declinedOpenerIds).toBeUndefined();
    expect(kept.state.run.declinedOpenerIds).toBeUndefined();
    const switched = practiceReduce(throughTheTutor().opened.state, {
      type: "run:inputsChanged",
      inputKey: "inputs-b",
    });
    expect(loadOf(switched.commands)?.declinedOpenerIds).toBeUndefined();
  });
});

describe("persistent opener — a fresh-problem request that throws", () => {
  const freshId = breakerCommandId(TRIGGER, "fresh");
  function thrown() {
    const { ended } = throughTheTutor();
    expect(kinds(ended.commands)).toContain("serveBreakerFresh");
    expect(openerAwaitingFresh(ended.state)).toBe(true);
    return practiceReduce(ended.state, { type: "server:breakerFreshFailed", id: freshId });
  }

  it("shows the retry card, never reloads into the chat", () => {
    const failed = thrown();
    expect(failed.commands).toEqual([]);
    expect(failed.state.breaker?.freshFailed).toBe(true);
    expect(breakerRecoveryNeeded(failed.state)).toBe(true);
    expect(openerAwaitingFresh(failed.state)).toBe(true);
    expect(failed.state.lane).toBeNull();
  });

  it("Try again re-sends the request", () => {
    const retried = practiceReduce(thrown().state, { type: "ui:retryBreakerLifecycle" });
    expect(retried.commands).toContainEqual(expect.objectContaining({ kind: "serveBreakerFresh", id: freshId }));
    expect(retried.state.breaker?.freshFailed).toBe(false);
  });

  it("Keep practicing records stopped and loads the day excluding that opener", () => {
    const left = practiceReduce(thrown().state, { type: "ui:breakerStop" });
    expect(left.commands).toContainEqual(
      expect.objectContaining({ kind: "recordBreakerLifecycle", operation: "stopped" }),
    );
    expect(loadOf(left.commands)).toMatchObject({ declinedOpenerIds: [TRIGGER] });
  });

  it("an empty REPLY is still the server's stop: no write, the day loads", () => {
    const { ended } = throughTheTutor();
    const unavailable = practiceReduce(ended.state, { type: "server:breakerFreshUnavailable", id: freshId });
    expect(kinds(unavailable.commands)).not.toContain("recordBreakerLifecycle");
    expect(unavailable.state.breaker).toBeNull();
    expect(loadOf(unavailable.commands)).toBeDefined();
  });

  it("while the request is in flight or failed, the trigger item cannot be answered", () => {
    const { ended } = throughTheTutor();
    for (const state of [ended.state, thrown().state]) {
      const e = entry({ itemId: TRIGGER_ITEM, clientEventId: "evt-trigger" });
      const submit = practiceReduce(state, {
        type: "ui:submit",
        answer: "3",
        clientEventId: e.clientEventId,
        entry: e,
      });
      expect(submit.state).toBe(state);
      expect(submit.commands).toEqual([]);
    }
  });

  it("the step-in's thrown request keeps its warm close", () => {
    const fresh = newPracticeState({ scholarId: SCHOLAR, itemCount: 1, itemId: "item-1" });
    const { state } = practiceReduce(fresh, {
      type: "hydrate:breaker",
      inputKey: INPUTS,
      episode: {
        triggerAttemptId: "attempt-step-in",
        triggerItemId: "item-1",
        triggerNodeKey: "n",
        domain: "whole-number-arithmetic",
        missStreak: 3,
        flow: { stage: "coach", repair: "done", coachUsed: true },
        repairStepIndex: null,
        freshItemId: null,
        easyItemId: null,
        confirmedLifecycle: ["repairShown", "coachEscalated"],
      },
    });
    const failed = practiceReduce(state, {
      type: "server:breakerFreshFailed",
      id: breakerCommandId("attempt-step-in", "fresh"),
    });
    expect(failed.state.breaker?.flow.stage).toBe("close");
    expect(failed.state.breaker?.freshFailed).toBeUndefined();
  });
});

describe("persistent opener — its fresh answer saved offline", () => {
  function queued() {
    const { ended } = throughTheTutor();
    const served = practiceReduce(ended.state, {
      type: "server:breakerFreshServed",
      id: breakerCommandId(TRIGGER, "fresh"),
      itemId: FRESH_ITEM,
    });
    const e = entry();
    return run(served.state, [
      { type: "ui:submit", answer: e.answer, clientEventId: e.clientEventId, entry: e },
      { type: "server:submitQueued", id: submitCommandId(e.clientEventId), queuedCount: 1 },
    ]);
  }

  it("writes no resume snapshot for the opener's one-item run", () => {
    const { state, commands } = queued();
    expect(state.item.phase.kind).toBe("queued");
    expect(kinds(commands)).not.toContain("saveResume");
  });

  it("the CTA (web and iPad: ui:breakerClose) reaches the close card with an honest line", () => {
    const closed = practiceReduce(queued().state, { type: "ui:breakerClose" });
    expect(closed.state.breaker?.flow.stage).toBe("close");
    expect(closed.state.breaker?.flow.fresh).toBeUndefined();
    expect(closed.state.terminal).toBe(false);
    expect(breakerCloseLine(closed.state.breaker!.flow, "persistent")).toBe(PERSISTENT_FRESH_QUEUED_CLOSE);
    const kept = practiceReduce(closed.state, { type: "ui:breakerContinue" });
    expect(loadOf(kept.commands)).toBeDefined();
  });

  it("Continue past an answer still in the outbox excludes the opener, so a reload that beats the drain cannot bring it back", () => {
    const closed = practiceReduce(queued().state, { type: "ui:breakerClose" });
    const kept = practiceReduce(closed.state, { type: "ui:breakerContinue" });
    // No stop: it would land before the queued answer and turn it away.
    expect(kinds(kept.commands)).not.toContain("recordBreakerLifecycle");
    expect(loadOf(kept.commands)).toMatchObject({ declinedOpenerIds: [TRIGGER], inputKey: INPUTS });
    expect(kept.state.run.declinedOpenerIds).toEqual([TRIGGER]);
    // Every later load on this mount names it too, until the page unmounts.
    const loaded = answerLoad(kept.state, kept.commands);
    const next = practiceReduce(loaded.state, { type: "run:reloadRequested" });
    expect(loadOf(next.commands)?.declinedOpenerIds).toEqual([TRIGGER]);
  });

  it("leaving after the answer is saved (queued or at the Saved close) records no stop", () => {
    const { state } = queued();
    // The stop would land before the queued answer drains and turn it away.
    expect(persistentOpenerStopTarget(state)).toBeNull();
    const closed = practiceReduce(state, { type: "ui:breakerClose" });
    expect(persistentOpenerStopTarget(closed.state)).toBeNull();
    // Before the answer, it still would.
    const { ended } = throughTheTutor();
    expect(persistentOpenerStopTarget(ended.state)).toBe(TRIGGER);
  });
});

describe("persistentChatFreshDisabled — the opener chat's way on", () => {
  it("waits out a reply in flight and a busy screen", () => {
    expect(persistentChatFreshDisabled({ loading: true }, false)).toBe(true);
    expect(persistentChatFreshDisabled({ loading: false }, true)).toBe(true);
    expect(persistentChatFreshDisabled({ loading: false }, false)).toBe(false);
  });
});

describe("persistent opener — failed-command outcomes still have a way forward", () => {
  // The earlier table modelled restorable lifecycle states only; these are
  // the outcomes of commands that failed, which it missed.
  const rows: { name: string; state: () => PracticeState }[] = [
    { name: "first lifecycle write failed", state: firstWriteFailed },
    {
      name: "fresh request threw",
      state: () =>
        practiceReduce(throughTheTutor().ended.state, {
          type: "server:breakerFreshFailed",
          id: breakerCommandId(TRIGGER, "fresh"),
        }).state,
    },
    { name: "fresh request in flight", state: () => throughTheTutor().ended.state },
  ];
  for (const row of rows) {
    it(`${row.name}: a control, an automatic step, or a leave that loads the day`, () => {
      const state = row.state();
      const recovery = breakerRecoveryNeeded(state);
      const inFlight = openerAwaitingFresh(state) && !state.breaker?.freshFailed;
      expect(recovery || inFlight).toBe(true);
      // And the leave from it always loads the day excluding the opener.
      const left = practiceReduce(state, { type: "ui:breakerStop" });
      expect(left.state.breaker).toBeNull();
      expect(loadOf(left.commands)).toMatchObject({ declinedOpenerIds: [TRIGGER] });
    });
  }
});

describe("withAbortTimeout — a stalled tutor chat request", () => {
  it("aborts and rejects at the timeout, even if the request ignores the signal", async () => {
    vi.useFakeTimers();
    try {
      let seen: AbortSignal | null = null;
      const stalled = withAbortTimeout((signal) => {
        seen = signal;
        return new Promise<never>(() => {});
      }, HANDOFF_FETCH_TIMEOUT_MS);
      const outcome = expect(stalled).rejects.toThrow("The request timed out");
      await vi.advanceTimersByTimeAsync(HANDOFF_FETCH_TIMEOUT_MS);
      await outcome;
      expect(seen!.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a request that answers in time is returned as is", async () => {
    await expect(withAbortTimeout(async () => "reply", 1_000)).resolves.toBe("reply");
  });
});
