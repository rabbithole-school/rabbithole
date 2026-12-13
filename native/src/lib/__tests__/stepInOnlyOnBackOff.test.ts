import { describe, expect, it } from "vitest";

import {
  gradeResultFromSubmitResponse,
  newPracticeState,
  practiceReduce,
  submitCommandId,
  type PracticeState,
  type SubmitAnswerResponse,
} from "../../../vendor/shared/practiceMachine";

// The iPad opens a three-miss step-in only when submitAnswer returns
// `backOff`. Since 2026-11-22 the server never sends it, so a miss streak must
// leave the vendored reducer in ordinary practice. This pins that contract on
// the iPad's own copy of the reducer; convex/__tests__/installedNativeCompat
// pins the server side.

function miss(state: PracticeState, n: number, response: SubmitAnswerResponse) {
  const clientEventId = `evt-${n}`;
  const entry = {
    clientEventId,
    itemId: `item-${n}`,
    answer: "999999",
    record: true,
    skillLabel: "Count to 10",
    queuedAt: n,
  };
  const submitted = practiceReduce(state, {
    type: "ui:submit",
    answer: entry.answer,
    clientEventId,
    entry,
  });
  const graded = practiceReduce(submitted.state, {
    type: "server:submitSucceeded",
    id: submitCommandId(clientEventId),
    result: gradeResultFromSubmitResponse(response, entry.itemId),
  });
  return graded;
}

function start() {
  return newPracticeState({ scholarId: "scholar-1", itemCount: 6, itemId: "item-1" });
}

describe("iPad step-in opens only on backOff", () => {
  it("three misses with no backOff open no step-in and emit no breaker command", () => {
    let state = start();
    for (let n = 1; n <= 3; n += 1) {
      const step = miss(state, n, { correct: false });
      expect(step.state.breaker).toBeNull();
      expect(step.commands.some((command) => /breaker/i.test(command.kind))).toBe(false);
      state = step.state;
    }
  });

  it("a response that still carries backOff opens one (the control)", () => {
    const step = miss(start(), 1, {
      correct: false,
      backOff: { missStreak: 3 },
      breakerRecovery: {
        triggerAttemptId: "attempt-1",
        triggerNodeKey: "count_to_10",
        domain: "whole-number-arithmetic",
      },
    });
    expect(step.state.breaker).not.toBeNull();
  });
});
