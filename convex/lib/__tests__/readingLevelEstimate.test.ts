import { describe, it, expect } from "vitest";
import { countWords, normalizeReadingLevel } from "../readingLevels";

// The grade comparison form and the word counter the talk-judgment floor uses.

describe("normalizeReadingLevel (the one grade comparison form)", () => {
  it("keeps canonical forms stable and collapses a .0 tenth", () => {
    expect(normalizeReadingLevel("Grade 7.3")).toBe("7.3");
    expect(normalizeReadingLevel("7.0")).toBe("7");
    expect(normalizeReadingLevel("7")).toBe(normalizeReadingLevel("7.0"));
    expect(normalizeReadingLevel("kindergarten")).toBe("K");
    expect(normalizeReadingLevel("university")).toBe("college");
    expect(normalizeReadingLevel("nonsense")).toBeNull();
  });
});

describe("countWords", () => {
  it("counts tokens containing a letter, not stray digits or dashes", () => {
    expect(countWords("I think - 3 - the moon is big")).toBe(6);
    expect(countWords("")).toBe(0);
  });
});
