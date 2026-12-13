import { describe, expect, it } from "vitest";
import {
  LEVEL_CHOICES,
  andList,
  competencyTitle,
  likelyRangeText,
  noDataAideSeed,
} from "./competencyDisplay";

const ASK =
  "Help me design a short activity that would let them show it, and tell me which other scholars in the class it could cover.";

describe("noDataAideSeed", () => {
  const base = {
    fullName: "Kai Kahale",
    enrolledGradeRank: 3,
    label: "Reading fluency",
    evidence: "writing" as const,
    notElicited: [],
  };

  it("never seeds the aide for a teacher-rated competency", () => {
    expect(noDataAideSeed({ ...base, label: "Accuracy", evidence: "teacher", reason: "not_rated" })).toBeNull();
    expect(noDataAideSeed({ ...base, label: "Accuracy", evidence: "teacher", reason: null })).toBeNull();
    expect(noDataAideSeed({ ...base, reason: "not_rated" })).toBeNull();
  });

  it("names the scholar, grade and competency, then the reason and the ask", () => {
    expect(noDataAideSeed({ ...base, reason: "none_yet" })).toBe(
      `Kai Kahale (grade 3) has no evidence yet for reading fluency. Rabbithole doesn't collect evidence for this yet. ${ASK}`,
    );
  });

  it.each([
    ["no_pieces", "They have fewer than two pieces of work that fit."],
    ["too_few_pieces", "They have fewer than two pieces of work that fit."],
    ["not_elicited", "None of their tasks asked for it."],
    ["not_scored", "Their work hasn't been scored yet."],
    ["too_few_parts", "Too few of its parts have a level yet."],
  ] as const)("gives the %s reason", (reason, sentence) => {
    expect(noDataAideSeed({ ...base, label: "Voice", reason })).toBe(
      `Kai Kahale (grade 3) has no evidence yet for voice. ${sentence} ${ASK}`,
    );
  });

  it("lists what the work never asked for", () => {
    expect(
      noDataAideSeed({
        ...base,
        label: "Organization",
        notElicited: ["paragraphs", "transitions", "a conclusion"],
        reason: "not_elicited",
      }),
    ).toBe(
      `Kai Kahale (grade 3) has no evidence yet for organization. Their work so far never asked for: paragraphs, transitions and a conclusion. None of their tasks asked for it. ${ASK}`,
    );
  });

  it("leaves the grade out when there is none, and says kindergarten for K", () => {
    expect(noDataAideSeed({ ...base, enrolledGradeRank: null, reason: "not_scored" })).toBe(
      `Kai Kahale has no evidence yet for reading fluency. Their work hasn't been scored yet. ${ASK}`,
    );
    expect(noDataAideSeed({ ...base, enrolledGradeRank: 0, notElicited: ["a retelling"], reason: "no_pieces" })).toBe(
      `Kai Kahale (kindergarten) has no evidence yet for reading fluency. Their work so far never asked for: a retelling. They have fewer than two pieces of work that fit. ${ASK}`,
    );
  });
});

describe("competencyTitle", () => {
  const nov = new Date(2026, 10, 24).getTime();
  it("names the month and enrolled grade", () => {
    expect(competencyTitle("Kai", nov, 3, 3.4)).toBe(
      "Kai's reading and writing vs. Common Core expectations for November of 3rd grade",
    );
  });
  it("falls back without an enrolled grade", () => {
    expect(competencyTitle("Kai", nov, null, null)).toBe("Kai's reading and writing");
  });
});

describe("likelyRangeText", () => {
  it("names the range in half grades", () => {
    expect(likelyRangeText(4, 5)).toBe("Likely between 4 and 5");
    expect(likelyRangeText(0, 1.5)).toBe("Likely between K and 1½");
    expect(likelyRangeText(4.5, 4.5)).toBe("Likely 4½");
    expect(likelyRangeText(null, 5)).toBeNull();
  });
});

describe("andList", () => {
  it("joins with commas and a final and", () => {
    expect(andList(["a"])).toBe("a");
    expect(andList(["a", "b"])).toBe("a and b");
    expect(andList(["a", "b", "c"])).toBe("a, b and c");
  });
});

describe("LEVEL_CHOICES", () => {
  it("covers K to 9 in halves with distinct labels", () => {
    expect(LEVEL_CHOICES).toHaveLength(19);
    expect(new Set(LEVEL_CHOICES.map((c) => c.label)).size).toBe(19);
    expect(LEVEL_CHOICES[9]).toEqual({ value: 4.5, label: "4½" });
  });
});
