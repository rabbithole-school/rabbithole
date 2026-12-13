import { describe, expect, test } from "vitest";
import {
  bandSpanText,
  bandSummary,
  groupBandSpan,
  groupGapsAideSeed,
  ladderCellTitle,
  noteDetail,
  scholarGapBand,
  scholarGapsAideSeed,
} from "./scienceDisplay";

// Midday UTC, so the date reads the same in any US or Hawaii time zone.
const DEC_3 = Date.UTC(2026, 11, 3, 12);

describe("ladderCellTitle", () => {
  test("gives the level, the count behind it and what the NGSS order covers by now", () => {
    expect(
      ladderCellTitle({
        scholarName: "Hoku Makani",
        label: "Physical science",
        shown: 9,
        total: 48,
        levelText: "2",
        gradeEquivalentText: "4½",
        paceShown: 25.5,
        wrongIdea: 1,
      }),
    ).toBe(
      "Hoku Makani · Physical science: level 2, from 9 of 48 shown in any order. The NGSS order covers about 26 by their grade equivalent (4½). 1 wrong idea on record.",
    );
  });

  test("says when nothing is shown, and makes no pace claim without a grade", () => {
    expect(
      ladderCellTitle({
        scholarName: "Hoku Makani",
        label: "Life science",
        shown: 0,
        total: 40,
        levelText: null,
        gradeEquivalentText: "4½",
        paceShown: 12,
        wrongIdea: 0,
      }),
    ).toBe("Hoku Makani · Life science: none of 40 shown yet.");
    expect(
      ladderCellTitle({
        scholarName: "Hoku Makani",
        label: "Life science",
        shown: 3,
        total: 40,
        levelText: "1",
        gradeEquivalentText: null,
        paceShown: null,
        wrongIdea: 0,
      }),
    ).toBe("Hoku Makani · Life science: level 1, from 3 of 40 shown in any order.");
  });
});

describe("scholarGapBand", () => {
  const rows = [
    { code: "3-PS2-1", band: "3" as const, state: "shown" as const },
    { code: "3-PS2-2", band: "3" as const, state: "seen" as const },
    { code: "4-PS3-1", band: "4" as const, state: "not_seen" as const },
    { code: "K-PS2-1", band: "K" as const, state: "not_seen" as const },
  ];

  test("draws from their own grade, then the next band up", () => {
    expect(scholarGapBand("3", rows)).toEqual({ band: "3", gaps: [rows[1]] });
    expect(scholarGapBand("3", rows.map((r) => (r.band === "3" ? { ...r, state: "shown" as const } : r)))).toEqual({
      band: "4",
      gaps: [rows[2]],
    });
  });

  test("starts at the bottom without a grade, and is null with nothing left", () => {
    expect(scholarGapBand(null, rows)?.band).toBe("K");
    expect(scholarGapBand("5", rows)).toBeNull();
  });
});

describe("groupBandSpan and bandSpanText", () => {
  test("runs from the youngest scholar's band to the oldest's", () => {
    expect(groupBandSpan(["4", "3", "5", null])).toEqual(["3", "4", "5"]);
    expect(groupBandSpan(["K", "1"])).toEqual(["K", "1"]);
    expect(groupBandSpan(["5", "7"])).toEqual(["5", "MS"]);
    expect(groupBandSpan([null])).toHaveLength(7);
  });

  test("words", () => {
    expect(bandSpanText(["3"])).toBe("grade 3");
    expect(bandSpanText(["3", "4", "5"])).toBe("grades 3–5");
    expect(bandSpanText(["K", "1", "2"])).toBe("kindergarten to grade 2");
    expect(bandSpanText(["MS"])).toBe("middle school");
    expect(bandSpanText(["5", "MS"])).toBe("grade 5 and middle school");
    expect(bandSpanText(["4", "5", "MS"])).toBe("grades 4–5 and middle school");
  });
});

describe("aide requests", () => {
  const gaps = Array.from({ length: 10 }, (_, i) => ({ code: `3-PS2-${i + 1}`, description: `Idea ${i + 1}.` }));

  test("a scholar's request lists eight and counts the rest", () => {
    const seed = scholarGapsAideSeed({
      scholarName: "Hoku Makani",
      gradeText: "grade 3",
      strandLabel: "physical science",
      bandText: "grade 3",
      gaps,
    })!;
    expect(seed.split("\n")[0]).toBe("Hoku Makani (grade 3) hasn't shown these grade 3 physical science expectations yet:");
    expect(seed).toContain("3-PS2-8: Idea 8.");
    expect(seed).not.toContain("Idea 9.");
    expect(seed).toContain("And 2 more: 3-PS2-9, 3-PS2-10.");
    expect(scholarGapsAideSeed({ scholarName: "Hoku", gradeText: null, strandLabel: null, bandText: "grade 3", gaps: [] })).toBeNull();
  });

  test("a group's request names the group", () => {
    const seed = groupGapsAideSeed({
      scholarNames: ["Hoku Makani", "Lehua Torres"],
      strandLabel: "earth and space science",
      bandsText: "grades 3–5",
      gaps: gaps.slice(0, 1),
    })!;
    expect(seed).toBe(
      "Nobody in this group (Hoku Makani and Lehua Torres) has shown these grades 3–5 earth and space science expectations yet:\n3-PS2-1: Idea 1.\nHelp me design one activity that would let the group show several of them.",
    );
  });
});

describe("bandSummary", () => {
  test("totals every state", () => {
    expect(bandSummary({ shown: 1, wrong_idea: 1, seen: 1, not_seen: 12 })).toBe(
      "1 of 15 shown · 1 wrong idea · 1 seen below the bar",
    );
    expect(bandSummary({ shown: 0, wrong_idea: 0, seen: 0, not_seen: 9 })).toBe("0 of 9 shown");
  });
});

describe("noteDetail", () => {
  test("gives the Bloom level, or that the note records a wrong idea", () => {
    expect(noteDetail({ masteryLevel: 2.4, isWrongIdea: false, observedAt: DEC_3 }, DEC_3)).toBe("Apply (2.4) · Dec 3");
    expect(noteDetail({ masteryLevel: 1, isWrongIdea: true, observedAt: DEC_3 }, DEC_3)).toBe("Wrong idea · Dec 3");
    expect(noteDetail({ masteryLevel: 1, isWrongIdea: true, isAddressed: true, observedAt: DEC_3 }, DEC_3)).toBe(
      "Wrong idea, addressed · Dec 3",
    );
  });

  test("adds the year for a note from another year", () => {
    const lastYear = Date.UTC(2025, 3, 10, 12);
    expect(noteDetail({ masteryLevel: 1, isWrongIdea: false, observedAt: lastYear }, DEC_3)).toBe(
      "Understand (1.0) · Apr 10, 2025",
    );
  });
});
