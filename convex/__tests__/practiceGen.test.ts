import { describe, expect, test } from "vitest";
import {
  generatedAnswerUnit,
  MAX_AVOID_PROMPT_CHARS,
  MAX_AVOID_PROMPTS,
  normalizeInstructionAtoms,
  sanitizeAvoidPrompts,
  stepsUseExampleNumbers,
  WORKED_EXAMPLE_TOOL,
} from "../practiceGen";
import { verifyInstructionContent } from "../lib/practice/instructionVerify";

describe("sanitizeAvoidPrompts", () => {
  test("keeps only the first 20 non-empty prompts", () => {
    const prompts = Array.from({ length: 25 }, (_, index) => `Prompt ${index + 1}`);

    expect(sanitizeAvoidPrompts(prompts)).toEqual(
      prompts.slice(0, MAX_AVOID_PROMPTS),
    );
  });

  test("truncates each prompt to 300 characters", () => {
    expect(sanitizeAvoidPrompts(["x".repeat(500)])).toEqual([
      "x".repeat(MAX_AVOID_PROMPT_CHARS),
    ]);
  });

  test("drops empty and whitespace-only prompts", () => {
    expect(sanitizeAvoidPrompts(["", "   ", "\n\t", "Keep me"])).toEqual([
      "Keep me",
    ]);
  });

  test("passes normal input through unchanged", () => {
    const prompts = ["What is 6 × 7?", "Share 12 shells among 3 groups."];

    expect(sanitizeAvoidPrompts(prompts)).toEqual(prompts);
  });
});

// Why: "Show me another" examples reach a scholar unstored, and in a live eval
// (2026-12-12) 7 of 30 stated one problem while their steps worked another.
describe("Show me another — the steps must work the stated question", () => {
  test("the tool asks for the question before the steps (the model writes in schema order)", () => {
    const fields = Object.keys(WORKED_EXAMPLE_TOOL.input_schema.properties);
    expect(fields.indexOf("examplePrompt")).toBeLessThan(fields.indexOf("steps"));
  });

  test("rejects steps that work a different problem (a real generated example)", () => {
    expect(
      stepsUseExampleNumbers({
        examplePrompt:
          "List all the factors of 18. Then list the first six multiples of 3. Which number appears in both lists?",
        steps: [
          "Factors of 20 are numbers that divide 20 evenly with no remainder. Test small whole numbers: 1 × 20 = 20, 2 × 10 = 20, 4 × 5 = 20.",
          "List all the factors from the multiplication pairs: 1, 2, 4, 5, 10, and 20.",
          "Multiples of 5 are numbers you reach by counting up by 5s: 5, 10, 15, 20, 25, 30, 35, 40.",
          "Notice that 20 appears in both lists—it's a factor of 20 and also a multiple of 5.",
        ],
      }),
    ).toBe(false);
  });

  test("accepts steps that use every number in the question", () => {
    expect(
      stepsUseExampleNumbers({
        examplePrompt: "A bookstore has 80 books. If 50 percent of them are mystery novels, how many are mysteries?",
        steps: ["50 percent means 50 out of 100, or 1/2.", "1/2 × 80 = 40."],
      }),
    ).toBe(true);
  });

  test("ignores 0, 1 and numbers written as words", () => {
    expect(
      stepsUseExampleNumbers({
        examplePrompt: "Is 1 a factor of 12? List the first three multiples of 12.",
        steps: ["Every number is a multiple of one.", "Count by 12s: 12, 24, 36."],
      }),
    ).toBe(true);
  });
});

describe("instruction Launchpad generation", () => {
  test("an unparseable generated try_it is rejected by the existing verify gate", () => {
    const atoms = normalizeInstructionAtoms([
      {
        kind: "try_it",
        strategyLabel: "Combine equal groups",
        steps: ["3 groups of 4 make 12", "12 + 4 = ___"],
        examplePrompt: "What is 4 groups of 4?",
        exampleAnswer: "not-a-number",
      },
    ]);

    expect(atoms).toHaveLength(1);
    expect(atoms[0]).toMatchObject({ kind: "try_it", answerType: "integer" });
    const result = verifyInstructionContent({
      title: "Combine equal groups",
      atoms,
    });
    expect(result.status).toBe("failed");
    expect(result.report).toMatch(/shared grader/i);
  });
});

describe("generatedAnswerUnit — the answer-unit gate on generated word problems", () => {
  const VOLUME_STEM = "A crate is 4 by 4 by 7. What is its volume in cubic centimeters?";

  test("no unit emitted → the item grades value-only, as it always has", () => {
    expect(generatedAnswerUnit(VOLUME_STEM, undefined)).toBeUndefined();
    expect(generatedAnswerUnit(VOLUME_STEM, "")).toBeUndefined();
  });

  test("a unit the stem asks for is kept, canonicalized to its display form", () => {
    expect(generatedAnswerUnit(VOLUME_STEM, "cm³")).toBe("cm³");
    // An alias for the same unit canonicalizes to the same display form.
    expect(generatedAnswerUnit(VOLUME_STEM, "cubic centimeters")).toBe("cm³");
  });

  test("a unit the STEM never asks for is dropped — it would be a wrong-answer trap", () => {
    // The model can emit a unit on a problem that never named one; requiring it
    // would mark a correct bare answer wrong, which is strictly worse than the
    // pre-existing unit-free grading.
    expect(generatedAnswerUnit("Maya packs 6 boxes with 7 shells each. How many shells?", "cm³")).toBeUndefined();
    // A trailing digit keeps the alias inside a larger token, not a named unit.
    expect(generatedAnswerUnit("The sample code is 8m4.", "m")).toBeUndefined();
  });

  test("a unit the grading registry can't normalize is dropped", () => {
    expect(generatedAnswerUnit("How many liters does the tank hold?", "liters")).toBeUndefined();
  });
});
