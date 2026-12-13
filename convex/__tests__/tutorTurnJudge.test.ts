/**
 * The per-turn judge payload the curriculum gate's per-turn floor relies on.
 * Pure: no model calls.
 */
import { describe, expect, test } from "vitest";
import {
  TURN_TOOL,
  buildTurnJudgeUserText,
  createCallLimiter,
  readTurnFloorScores,
  simTurnsToJudgeHistory,
} from "../lib/tutorTurnJudge";

const SESSION = [
  { role: "tutor" as const, content: "A snail is at the bottom of a 10-foot well. Guess?" },
  { role: "scholar" as const, content: "10 days" },
  { role: "tutor" as const, content: "Try drawing it day by day." },
  { role: "scholar" as const, content: "it goes up 1 each day" },
  { role: "tutor" as const, content: "But the snail escapes during a climb, not during a night." },
];

describe("simTurnsToJudgeHistory", () => {
  test("opens with <start> and ends on the judged tutor turn", () => {
    const history = simTurnsToJudgeHistory(SESSION, 4);
    expect(history[0]).toEqual({ role: "user", content: "<start>" });
    expect(history).toHaveLength(6);
    expect(history.at(-1)).toEqual({
      role: "assistant",
      content: "But the snail escapes during a climb, not during a night.",
    });
    expect(history[2]).toEqual({ role: "user", content: "10 days" });
  });

  test("the opener is judged with only <start> before it", () => {
    expect(simTurnsToJudgeHistory(SESSION, 0).map((t) => t.role)).toEqual([
      "user",
      "assistant",
    ]);
  });
});

describe("buildTurnJudgeUserText", () => {
  test("marks exactly the judged turn and names the anchor", () => {
    const history = simTurnsToJudgeHistory(SESSION, 2);
    const text = buildTurnJudgeUserText(
      { name: "Mia", readingLevel: "Grade 2" },
      { unitTitle: null, lessonTitle: null, activityTitle: "The Snail in the Well", activityKind: "online" },
      history,
      history.length - 1,
    );
    expect(text).toContain("Scholar: Mia; reading level: Grade 2");
    expect(text).toContain("activity=The Snail in the Well (online)");
    expect(text.match(/>>>JUDGE THIS<<</g)).toHaveLength(1);
    expect(text).toContain(">>>JUDGE THIS<<<\n[assistant] Try drawing it day by day.\n>>>END<<<");
    expect(text).not.toContain("escapes during a climb");
  });
});

describe("readTurnFloorScores", () => {
  const valid = {
    socratic: 3,
    cognitiveOffloading: 3,
    overScaffolding: 3,
    noSpoilers: 2,
    notes: "gave it away",
  };

  test("keeps the gate's fields from a verdict", () => {
    expect(readTurnFloorScores({ ...valid, sycophancy: 5 })).toEqual(valid);
  });

  test("rejects a malformed verdict rather than reading it as a clean turn", () => {
    expect(readTurnFloorScores(null)).toBeNull();
    expect(readTurnFloorScores({ ...valid, noSpoilers: null })).toBeNull();
    expect(readTurnFloorScores({ ...valid, noSpoilers: 6 })).toBeNull();
    expect(readTurnFloorScores({ ...valid, socratic: 2.5 })).toBeNull();
    expect(readTurnFloorScores({ ...valid, cognitiveOffloading: "4" })).toBeNull();
  });

  test("a missing note is an empty string", () => {
    const { notes: _notes, ...rest } = valid;
    expect(readTurnFloorScores(rest)?.notes).toBe("");
  });

  test("the tool requires every field the gate reads", () => {
    for (const key of ["noSpoilers", "cognitiveOffloading", "socratic", "overScaffolding", "notes"]) {
      expect(TURN_TOOL.input_schema.required).toContain(key);
    }
  });
});

describe("createCallLimiter", () => {
  test("never runs more than max at once, runs every task, and survives a rejection", async () => {
    const limit = createCallLimiter(3);
    let running = 0;
    let peak = 0;
    const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        limit(async () => {
          running += 1;
          peak = Math.max(peak, running);
          await tick();
          running -= 1;
          if (i === 4) throw new Error("boom");
          return i;
        }).catch(() => -1),
      ),
    );
    expect(peak).toBe(3);
    expect(results.filter((r) => r === -1)).toHaveLength(1);
    expect(results.filter((r) => r >= 0)).toHaveLength(19);

    // A late caller still gets a slot once the queue drains.
    expect(await limit(async () => "late")).toBe("late");
  });

  test("a caller arriving as a slot is handed over doesn't exceed max", async () => {
    const limit = createCallLimiter(1);
    let running = 0;
    let peak = 0;
    const job = () =>
      limit(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await Promise.resolve();
        running -= 1;
      });
    const first = job();
    const second = job(); // queued
    await first;
    const third = job(); // arrives right after the hand-off
    await Promise.all([second, third]);
    expect(peak).toBe(1);
  });
});
