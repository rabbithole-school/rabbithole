import { describe, expect, it } from "vitest";
import { rawAnswersEqual } from "../convex/lib/practice/answers";
import {
  completedHintLadderText,
  gradeHintLadderCompletion,
  gradeableResultForStep,
  hintLadderRungAt,
  hintLadderStepCount,
  hintLadderBlocksMainSubmit,
  resolveHintLadderAttempt,
  applyStepFieldEdit,
  applyStepKey,
  applyStepOperatorKey,
  stepOperatorKeys,
} from "./hintLadder";
import { applyKey, sanitizePadInput } from "./practiceLoop";
import { extraFlatAnswerKey } from "../hooks/useFlatAnswerKeyboard";

const steps = [
  {
    text: "Find a common denominator for 4 and 3: 12.",
    blankText: "Find a common denominator: ___",
  },
  {
    text: "Convert: 1/4 = 3/12 and 1/3 = 4/12.",
    blankText: "Convert both fractions: ___",
  },
  {
    text: "Add and simplify: 3/12 + 4/12 = 7/12.",
    blankText: "Add and simplify: ___",
  },
];

describe("deterministic hint ladder", () => {
  it("degrades no-step and one-step items directly to the coach", () => {
    expect(hintLadderStepCount(undefined)).toBe(0);
    expect(hintLadderStepCount([])).toBe(0);
    expect(hintLadderStepCount([{ text: "The final answer is 4." }])).toBe(0);
    expect(hintLadderRungAt([{ text: "The final answer is 4." }], 0)).toBeNull();
  });

  it("serves intermediate rungs in order and never addresses the final step", () => {
    expect(hintLadderStepCount(steps)).toBe(2);
    expect(hintLadderRungAt(steps, 0)).toMatchObject({
      kind: "completion",
      stepIndex: 0,
      expected: "12",
      answerType: "integer",
    });
    expect(hintLadderRungAt(steps, 1)).toEqual({
      kind: "reveal",
      stepIndex: 1,
      text: steps[1].text,
    });
    expect(hintLadderRungAt(steps, 2)).toBeNull();
    expect(JSON.stringify([hintLadderRungAt(steps, 0), hintLadderRungAt(steps, 1)]))
      .not.toContain("7/12");
  });

  it("only grades a step with one honest result value", () => {
    const rung = hintLadderRungAt(steps, 0);
    expect(rung).not.toBeNull();
    expect(gradeableResultForStep(steps[1])).toBeNull();
    expect(gradeHintLadderCompletion(rung!, "12.0", rawAnswersEqual)).toBe(true);
    expect(gradeHintLadderCompletion(rung!, "13", rawAnswersEqual)).toBe(false);
    if (rung?.kind === "completion") {
      expect(completedHintLadderText(rung)).toBe("Find a common denominator: 12");
    }
  });

  it("a wrong try reveals the value and completes instead of asking forever", () => {
    const rung = hintLadderRungAt(steps, 0);
    expect(rung).not.toBeNull();
    expect(resolveHintLadderAttempt(rung!, "13", rawAnswersEqual)).toEqual({
      completed: true,
      correct: false,
      revealedAfterWrong: true,
    });
  });

  it("the correct completion path remains completed without a reveal", () => {
    const rung = hintLadderRungAt(steps, 0);
    expect(rung).not.toBeNull();
    expect(resolveHintLadderAttempt(rung!, "12", rawAnswersEqual)).toEqual({
      completed: true,
      correct: true,
      revealedAfterWrong: false,
    });
  });

  it("blocks main submit only during the atomic serve, never for an active rung", () => {
    expect(
      hintLadderBlocksMainSubmit({
        servePending: true,
        activeCompletion: false,
      }),
    ).toBe(true);
    expect(
      hintLadderBlocksMainSubmit({
        servePending: false,
        activeCompletion: true,
      }),
    ).toBe(false);
  });

  it("grades equivalent intermediate fractions through the canonical comparator", () => {
    const rung = hintLadderRungAt(
      [
        { text: "Simplify: 6/8 = 3/4.", blankText: "Simplify 6/8: ?" },
        { text: "Use that result to finish the item." },
      ],
      0,
    );
    expect(rung).toMatchObject({ kind: "completion", answerType: "fraction" });
    expect(gradeHintLadderCompletion(rung!, "6/8", rawAnswersEqual)).toBe(true);
  });

  it("grades generated Unicode operator steps through the existing expression parser", () => {
    const rung = hintLadderRungAt(
      [
        {
          text: "Dividing by 1/8 means multiply by 8: 2 × 8.",
          blankText: "Multiply by the reciprocal of 1/8: ?",
        },
        { text: "Use that product to finish the division." },
      ],
      0,
    );
    expect(rung).toMatchObject({
      kind: "completion",
      expected: "2 × 8",
      answerType: "expression",
    });
    expect(gradeHintLadderCompletion(rung!, "2*8", rawAnswersEqual)).toBe(true);
    expect(gradeHintLadderCompletion(rung!, "2 × 8", rawAnswersEqual)).toBe(true);
    expect(gradeHintLadderCompletion(rung!, "16", rawAnswersEqual)).toBe(true);
    expect(gradeHintLadderCompletion(rung!, "15", rawAnswersEqual)).toBe(false);
  });
});

describe("a worked step whose answer is an expression", () => {
  const rung = (expected: string, answerType: "expression" | "integer" = "expression") => ({
    answerType,
    expected,
  });

  it("offers only the operators its own answer contains", () => {
    expect(stepOperatorKeys(rung("40 + 9"))).toEqual(["+"]);
    expect(stepOperatorKeys(rung("50 − 1"))).toEqual(["-"]);
    expect(stepOperatorKeys(rung("6 * (40 + 9)"))).toEqual(["+", "×", "(", ")"]);
    // A leading minus is a sign, and a number answer needs no operator at all.
    expect(stepOperatorKeys(rung("-7"))).toEqual([]);
    expect(stepOperatorKeys(rung("49", "integer"))).toEqual([]);
    expect(stepOperatorKeys(rung("3/4"))).toEqual([]);
  });

  it("can be typed in order and grades right; without the operator it cannot", () => {
    let typed = "";
    for (const key of ["4", "0"]) typed = applyKey(typed, key);
    typed = applyStepOperatorKey(typed, "+");
    typed = applyKey(typed, "9");
    expect(typed).toBe("40 + 9");
    const step = { kind: "completion" as const, stepIndex: 0, prompt: "49 = __", expected: "40 + 9", answerType: "expression" as const };
    expect(gradeHintLadderCompletion(step, typed.trim(), rawAnswersEqual)).toBe(true);
    expect(gradeHintLadderCompletion(step, "409", rawAnswersEqual)).toBe(false);
  });

  it("a minus on an empty field is a sign; brackets land bare", () => {
    expect(applyStepOperatorKey("", "-")).toBe("-");
    expect(applyStepOperatorKey("50", "-")).toBe("50 - ");
    expect(applyStepOperatorKey("6 × ", "(")).toBe("6 × (");
  });
});

describe("a worked step's operators survive every entry path", () => {
  const step = (expected: string) => ({
    kind: "completion" as const,
    stepIndex: 0,
    prompt: "__",
    expected,
    answerType: "expression" as const,
  });
  const grades = (expected: string, typed: string) =>
    gradeHintLadderCompletion(step(expected), typed.trim(), rawAnswersEqual);

  // iPad: digits by hardware keyboard, the operator by the on-screen key row.
  // Every hardware edit re-sanitizes the WHOLE field (onChangeText), so the
  // operator must survive the next keystroke.
  it.each([
    ["40 + 9", ["4", "0"], "+", ["9"]],
    ["50 - 1", ["5", "0"], "-", ["1"]],
    ["6 × 4", ["6"], "×", ["4"]],
    ["48 ÷ 6", ["4", "8"], "÷", ["6"]],
  ] as const)("iPad: %s by hardware digits and the on-screen operator key", (expected, before, op, after) => {
    const operators = stepOperatorKeys(step(expected));
    const hardware = (value: string, key: string) =>
      sanitizePadInput("expression", value + key, { operators });
    let value = "";
    for (const key of before) value = hardware(value, key);
    value = applyStepOperatorKey(value, op);
    for (const key of after) value = hardware(value, key);
    expect(value).toBe(expected);
    expect(grades(expected, value)).toBe(true);
    // Without the step's operators the next edit strips "×", "÷" and a binary
    // "-" (the bug): "6 × 4" became "6  4".
    if (op !== "+") {
      expect(sanitizePadInput("expression", `${before.join("")} ${op} ${after.join("")}`)).not.toContain(op);
    }
  });

  it("iPad: every other field keeps the leading-sign-only rule", () => {
    expect(sanitizePadInput("expression", "50 - 1")).toBe("50  1");
    expect(sanitizePadInput("expression", "-5")).toBe("-5");
    expect(sanitizePadInput("integer", "5-3", { operators: [] })).toBe("53");
  });

  it("web: the keyboard reaches the step's offered operators only", () => {
    const keys = (expected: string) => stepOperatorKeys(step(expected)).join("");
    expect(extraFlatAnswerKey("+", keys("40 + 9"))).toBe("+");
    expect(extraFlatAnswerKey("+", keys("50 - 1"))).toBeNull();
    expect(extraFlatAnswerKey("*", keys("6 × 4"))).toBe("×");
    expect(extraFlatAnswerKey("*", keys("40 + 9"))).toBeNull();
    expect(extraFlatAnswerKey("(", keys("6 × (40 + 9)"))).toBe("(");
  });

  it.each([
    ["40 + 9", ["4", "0", "+", "9"]],
    ["50 - 1", ["5", "0", "-", "1"]],
    ["6 × 4", ["6", "×", "4"]],
    ["48 / 6", ["4", "8", "/", "6"]],
  ] as const)("web: %s typed in order grades right", (expected, keys) => {
    const operators = stepOperatorKeys(step(expected));
    let value = "";
    for (const key of keys) value = applyStepKey(value, key, operators, applyKey);
    expect(grades(expected, value)).toBe(true);
  });

  it("web: '-' on an empty step field, or where the step offers none, stays the sign", () => {
    expect(applyStepKey("", "-", ["-"], applyKey)).toBe("-");
    expect(applyStepKey("50", "-", ["+"], applyKey)).toBe("-50");
  });

  it("unspaced forms grade the same as spaced ones", () => {
    for (const [expected, typed] of [
      ["40 + 9", "40+9"],
      ["50 - 1", "50-1"],
      ["6 × 4", "6×4"],
      ["6 × 4", "6*4"],
      ["48 ÷ 6", "48÷6"],
      ["48 ÷ 6", "48/6"],
      ["6 × (40 + 9)", "6×(40+9)"],
    ]) {
      expect(grades(expected!, typed!)).toBe(true);
    }
  });
});

describe("iPad hardware keyboard on a worked step: every key through the field's own edit", () => {
  const step = (expected: string) => ({
    kind: "completion" as const,
    stepIndex: 0,
    prompt: "__",
    expected,
    answerType: "expression" as const,
  });
  /** Type each key the way iOS hands it over: the whole new text, through
   *  applyStepFieldEdit and the field's sanitizer (NativePracticeControls). */
  function typeAll(expected: string, keys: readonly string[]) {
    const operators = stepOperatorKeys(step(expected));
    const sanitize = (raw: string) => sanitizePadInput("expression", raw, { operators });
    let value = "";
    for (const key of keys) value = applyStepFieldEdit(value, value + key, operators, sanitize);
    return value;
  }

  it.each([
    ["40 + 9", ["4", "0", "+", "9"], "40 + 9"],
    ["50 - 1", ["5", "0", "-", "1"], "50 - 1"],
    ["6 × 4", ["6", "*", "4"], "6 × 4"],
    ["6 × (40 + 9)", ["6", "*", "(", "4", "0", "+", "9", ")"], "6 × (40 + 9)"],
  ] as const)("%s typed on the keyboard alone", (expected, keys, shown) => {
    const value = typeAll(expected, keys);
    expect(value).toBe(shown);
    expect(gradeHintLadderCompletion(step(expected), value.trim(), rawAnswersEqual)).toBe(true);
  });

  it("a leading '-' is still the sign, and a step with no '-' keeps the old rule", () => {
    expect(typeAll("-7 + 2", ["-", "7"])).toBe("-7");
    expect(typeAll("40 + 9", ["4", "0", "-", "9"])).toBe("409");
  });

  it("a pasted or multi-character change is only sanitized", () => {
    const operators = stepOperatorKeys(step("6 × 4"));
    const sanitize = (raw: string) => sanitizePadInput("expression", raw, { operators });
    expect(applyStepFieldEdit("", "6 × 4", operators, sanitize)).toBe("6 × 4");
    expect(applyStepFieldEdit("6 × 4", "6 × ", operators, sanitize)).toBe("6 × ");
  });
});
