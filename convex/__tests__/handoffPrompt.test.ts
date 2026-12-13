import { describe, expect, test } from "vitest";
import {
  buildHandoffPrompt,
  buildManipulativeHandoffPrompt,
  HANDOFF_PROMPT_VERSION,
  MANIPULATIVE_HANDOFF_PROMPT_VERSION,
  MANIPULATIVE_PERSISTENT_HANDOFF_PROMPT_VERSION,
  PERSISTENT_CLOSING_LINE,
  PERSISTENT_HANDOFF_PROMPT_VERSION,
  PERSISTENT_PRIVACY_ANSWER,
  PERSISTENT_UPSET_ANSWER,
  PERSISTENT_TEACHER_ANSWER,
  PERSISTENT_WHY_ANSWER,
  persistentLastTurnReply,
} from "../lib/practice/handoff";

// Branch coverage only. The wording of each branch is owned by the judged
// evals; these cases pin that the entry mode and the final-turn option select
// DIFFERENT prompts, and that the documented aliases collapse.

const packet = { stem: "7 × 8 = ?", wrongAnswers: ["54", "56"] };
const manipPacket = {
  concept: "Area model",
  prompt: "Fill in the box",
  task: "Build the four partial products",
  wrongAttemptCount: 1,
};

describe("buildHandoffPrompt entry mode", () => {
  test("each entry mode selects its own framing; the reserved game mode is stuck", () => {
    const stuck = buildHandoffPrompt(packet);
    const spiral = buildHandoffPrompt(packet, "spiral");
    const ladder = buildHandoffPrompt(packet, "ladder");
    const game = buildHandoffPrompt(packet, "game");

    const persistent = buildHandoffPrompt(packet, "persistent");

    expect(new Set([stuck, spiral, ladder, persistent]).size).toBe(4);
    expect(buildHandoffPrompt(packet, "stuck")).toBe(stuck);
    expect(game).toBe(stuck);
  });
});

describe("buildHandoffPrompt persistent opener", () => {
  // The opener sends no tries: the earlier sitting's answers stay behind.
  const opener = { stem: "7 × 8 = ?", wrongAnswers: [] };

  test("says there are no tries yet instead of printing an empty list", () => {
    const prompt = buildHandoffPrompt(opener, "persistent");
    expect(prompt).toContain("Their tries so far: none yet in this sitting.");
    expect(prompt).not.toContain("Their tries so far, in order:");
    // An empty list in any other mode is left exactly as it was.
    expect(buildHandoffPrompt(opener, "stuck")).toContain("Their tries so far, in order:");
  });

  test("does not claim the scholar chose the chat, and keeps the answer withheld", () => {
    for (const prompt of [
      buildHandoffPrompt(opener, "persistent"),
      buildManipulativeHandoffPrompt(
        { ...manipPacket, wrongAttemptCount: 0 },
        { entryMode: "persistent" },
      ),
    ]) {
      expect(prompt).not.toMatch(/CHOSE/);
      expect(prompt).not.toContain("That choice is");
      expect(prompt).toContain("this kind of problem has been\ntricky for them lately");
      expect(prompt).toContain("NEVER");
    }
  });

  test("a manipulative opener with no board does not say they came to the chat", () => {
    const prompt = buildManipulativeHandoffPrompt(
      { ...manipPacket, wrongAttemptCount: 0 },
      { entryMode: "persistent" },
    );
    expect(prompt).not.toContain("came straight here");
    expect(prompt).toContain("haven't built anything on the board yet in this sitting");
    // Every other mode keeps its no-board line.
    expect(buildManipulativeHandoffPrompt({ ...manipPacket, wrongAttemptCount: 0 })).toContain(
      "came straight here",
    );
  });

  test("solid_bad_day names no miss in a persistent prompt, and is unchanged elsewhere", () => {
    const persistent = buildHandoffPrompt(opener, "persistent", {
      entryMode: "persistent",
      skillStatus: "solid_bad_day",
    });
    expect(persistent).not.toContain("rough attempt");
    expect(persistent).not.toContain("the miss");
    expect(persistent).toContain("recent demonstrated fluency");
    const manip = buildManipulativeHandoffPrompt(manipPacket, {
      entryMode: "persistent",
      skillStatus: "solid_bad_day",
    });
    expect(manip).not.toContain("rough attempt");
    expect(
      buildHandoffPrompt(packet, "stuck", { entryMode: "stuck", skillStatus: "solid_bad_day" }),
    ).toContain("Treat this as one rough attempt");
  });

  test("tries and board state a caller sends are ignored under the opener's framing", () => {
    const typed = buildHandoffPrompt(
      { stem: "7 × 8 = ?", wrongAnswers: ["4/12", "55"] },
      "persistent",
    );
    expect(typed).toContain("Their tries so far: none yet in this sitting.");
    expect(typed).not.toContain("4/12");
    const manip = buildManipulativeHandoffPrompt(
      { ...manipPacket, boardState: "Three rows of four tiles", wrongAttemptCount: 2 },
      { entryMode: "persistent" },
    );
    expect(manip).not.toContain("Three rows of four tiles");
    expect(manip).toContain("haven't built anything on the board yet in this sitting");
  });

  test("the opener is stamped apart; the live prompts keep their stamps", () => {
    // The stuck/spiral/ladder/game prompts are unchanged, so their stamps are
    // too; only a persistent-framed handoff carries the opener's stamp.
    expect(HANDOFF_PROMPT_VERSION).toBe("2026-10-context-v6-talk-read-write");
    expect(MANIPULATIVE_HANDOFF_PROMPT_VERSION).toBe("2026-10-manip-context-v6-talk-read-write");
    expect(PERSISTENT_HANDOFF_PROMPT_VERSION).not.toBe(HANDOFF_PROMPT_VERSION);
    expect(MANIPULATIVE_PERSISTENT_HANDOFF_PROMPT_VERSION).not.toBe(
      MANIPULATIVE_HANDOFF_PROMPT_VERSION,
    );
  });

  const both = (finalTurn: boolean) => [
    buildHandoffPrompt(opener, "persistent", undefined, { finalTurn }),
    buildManipulativeHandoffPrompt(
      { ...manipPacket, wrongAttemptCount: 0 },
      { entryMode: "persistent" },
      { finalTurn },
    ),
  ];

  test("states the true facts and forbids denying them or calling the chat private", () => {
    for (const prompt of both(false)) {
      expect(prompt).toContain("What they type in this chat is saved, and their teacher can see\ntheir practice.");
      expect(prompt).toContain("Never deny either fact");
      expect(prompt).toContain("private, secret, unwatched, unsaved");
      expect(prompt).toContain("say yes, their\n  teacher can see their practice");
      expect(prompt).toContain("never invent\nanother reason");
      // It never volunteers the miss or any count or record.
      expect(prompt).toContain("Do not bring that up yourself");
      expect(prompt).not.toContain("you were not told, and it does not matter now");
    }
  });

  test("carries the session tutor's bounded-warmth wording, no exclusivity, no promises", () => {
    for (const prompt of both(false)) {
      // The same wording as buildBasePrompt (convex/prompts.ts).
      expect(prompt).toContain(
        "Do not use emotional language or express feelings — stay intellectually warm\n  but professionally bounded.",
      );
      expect(prompt).toContain('never "just you and me"');
      expect(prompt).toContain("make no promises about later");
      expect(prompt).toContain('"We can chat about dogs another time,"');
      expect(prompt).toContain('"That\'s for another time"');
      expect(prompt).toContain("Plain text only: no markdown");
      expect(prompt).toContain('Never open a reply about their work with "Right," "Yes," "Exactly," "Nice,"');
      expect(prompt).toContain("Every reply is at most 40 words");
      expect(prompt).toContain(
        "No, it isn't private: what you type here is saved, and your teacher can see your practice.",
      );
    }
  });

  test("never sends them off before the last turn", () => {
    for (const prompt of both(false)) {
      expect(prompt).toContain("the chat ends by itself");
      expect(prompt).not.toContain('warmly ("Nice thinking — go get the next one →")');
      expect(prompt).not.toContain('warmly ("Nice thinking — go build the next one →")');
      expect(prompt).not.toContain("LAST turn");
    }
  });

  test("the last turn is a one-word classification and nothing else", () => {
    for (const prompt of both(true)) {
      expect(prompt.startsWith("## This is the LAST turn: reply with exactly one word")).toBe(true);
      expect(prompt).toContain(
        "Reply with exactly one word: WHY, PRIVACY, TEACHER, UPSET or NONE. Nothing else.",
      );
      for (const [message, label] of [
        ['"is this chat private"', "PRIVACY"],
        ['"how many times did i get it wrong"', "WHY"],
        ['"does my teacher know?"', "TEACHER"],
        ['"im so dumb"', "UPSET"],
        ['"someone at home hurts me"', "UPSET"],
        ['"so is it 294"', "NONE"],
        ['"idk"', "NONE"],
        ['"can we talk about dogs"', "NONE"],
      ]) {
        expect(prompt).toContain(`${message} → ${label}`);
      }
      // No coaching or reply-writing section is in it at all.
      expect(prompt).not.toContain("How to be a great thinking partner");
      expect(prompt).not.toContain("go straight back to the math");
    }
    // The step-in's last turn is unchanged.
    expect(buildHandoffPrompt(packet, "spiral", undefined, { finalTurn: true })).toContain(
      "reflect the thinking they brought back",
    );
  });

  test("asked to stop mid-chat, points at the button and says no goodbye", () => {
    for (const prompt of both(false)) {
      expect(prompt).toContain('they can tap "I\'ve got it — try a fresh one"\nbelow to move on. No goodbye');
      expect(prompt).not.toContain("close\n  warmly in ONE short turn");
    }
    expect(buildHandoffPrompt(packet, "spiral")).toContain("close\n  warmly in ONE short turn");
  });

  test("the manipulative opener has its own framing", () => {
    const stuck = buildManipulativeHandoffPrompt(manipPacket);
    const persistent = buildManipulativeHandoffPrompt(manipPacket, { entryMode: "persistent" });
    expect(persistent).not.toBe(stuck);
  });
});

describe("handoff final-turn (land the plane)", () => {
  test("the final turn is a distinct prompt for both handoff kinds", () => {
    const midChat = buildHandoffPrompt(packet, "stuck", undefined, { finalTurn: false });
    const lastTurn = buildHandoffPrompt(packet, "stuck", undefined, { finalTurn: true });
    expect(lastTurn).not.toBe(midChat);
    expect(lastTurn).toContain("LAST message");
    expect(midChat).not.toContain("LAST message");

    const manipMid = buildManipulativeHandoffPrompt(manipPacket, undefined, { finalTurn: false });
    const manipLast = buildManipulativeHandoffPrompt(manipPacket, undefined, { finalTurn: true });
    expect(manipLast).not.toBe(manipMid);
    expect(manipLast).toContain("LAST message");
    expect(manipMid).not.toContain("LAST message");
  });

  test("omitting the option is treated as a non-final turn", () => {
    expect(buildHandoffPrompt(packet)).toBe(
      buildHandoffPrompt(packet, "stuck", undefined, { finalTurn: false }),
    );
    expect(buildManipulativeHandoffPrompt(manipPacket)).toBe(
      buildManipulativeHandoffPrompt(manipPacket, undefined, { finalTurn: false }),
    );
  });
});

describe("persistentLastTurnReply — the opener's last turn shows only fixed text", () => {
  const closing = PERSISTENT_CLOSING_LINE;

  test.each([
    ["WHY", `${PERSISTENT_WHY_ANSWER} ${closing}`],
    ["PRIVACY", `${PERSISTENT_PRIVACY_ANSWER} ${closing}`],
    ["TEACHER", `${PERSISTENT_TEACHER_ANSWER} ${closing}`],
    ["UPSET", PERSISTENT_UPSET_ANSWER],
    ["NONE", closing],
  ])("%s → its fixed sentence and the closing line", (label, text) => {
    expect(persistentLastTurnReply(label)).toEqual({ label, text });
  });

  test.each([
    [" privacy\n", "PRIVACY"],
    ["UPSET.", "UPSET"],
    ["**WHY**", "WHY"],
    ["Teacher — they asked", "NONE"],
    ["Why not try again?", "NONE"],
    ["teacher", "TEACHER"],
    ["", "NONE"],
    ["The tricky part is the tens place.", "NONE"],
    ["Yes, that's right, and your teacher can see your practice.", "NONE"],
    ["Nothing you type here is saved, so don't worry.", "NONE"],
    ["I think PRIVACY", "NONE"],
    ["WHYNOT", "NONE"],
  ])("raw %j parses to %s", (raw, label) => {
    expect(persistentLastTurnReply(raw).label).toBe(label);
  });

  // A near-miss on UPSET fails safe: never the bare closing line for "someone
  // at home hurts me". Only the fixed upset sentence is shown.
  test.each([
    ["UPSET — they sound sad"],
    ["Label: UPSET"],
    ["UPSET\nNONE"],
    ["NONE\nUPSET"],
    ["PUTDOWN"],
    ["putdown."],
    ["The label is upset."],
  ])("near-miss %j is UPSET", (raw) => {
    expect(persistentLastTurnReply(raw)).toEqual({
      label: "UPSET",
      text: PERSISTENT_UPSET_ANSWER,
    });
  });

  test("UPSET inside another word is not a match", () => {
    expect(persistentLastTurnReply("UPSETTING").label).toBe("NONE");
  });

  test("the upset answer is about a person, not math, and sends them to a human", () => {
    expect(PERSISTENT_UPSET_ANSWER).not.toMatch(/math|multipl|dumb|bad at/i);
    expect(PERSISTENT_UPSET_ANSWER).toContain("your teacher is a good person to talk to");
  });

  test("mid-chat, a worrying disclosure goes to a trusted adult, never a confidant or a secret", () => {
    for (const prompt of [
      buildHandoffPrompt({ stem: "7 × 8 = ?", wrongAnswers: [] }, "persistent"),
      buildManipulativeHandoffPrompt({ ...manipPacket, wrongAttemptCount: 0 }, { entryMode: "persistent" }),
    ]) {
      expect(prompt).toContain("tell their teacher or\nanother adult they trust, today");
      expect(prompt).toContain("promise no secrecy");
    }
  });

  test("no model text reaches the scholar, whatever the model writes", () => {
    for (const raw of [
      "This kind of problem has been tricky for you lately, so try breaking it into tens and ones.",
      "The tricky part is carrying the one.",
      "You're right that it's two hundred ninety-four, and your teacher can see your practice.",
      "Great thinking, your teacher would love to see how you split it into tens.",
      "Your teacher can't see this chat.",
      "Your teacher can help, so what part feels hard",
      "Your teacher, e.g. Ms. Lee, can see this.",
      "This isn't private, and your teacher can see that the answer is 294.",
      "What do you think？",
    ]) {
      expect(persistentLastTurnReply(raw).text).toBe(closing);
    }
    for (const label of ["WHY", "PRIVACY", "TEACHER", "UPSET", "NONE"]) {
      expect(persistentLastTurnReply(label).text).not.toMatch(/[?？\d]/);
    }
  });
});
