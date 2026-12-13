import { describe, expect, test } from "vitest";
import type { ParentCompetencyArea } from "@/convex/competencyScores";
import {
  levelsSnapshotLine,
  levelsStartAt,
  meetsGrade,
  readingRollupCounts,
  readingHomeCard,
  readingRollupLine,
} from "./parentReadingWritingDisplay";

// November, 3rd grade: the grade equivalent is 3.4.
const NOV = new Date(2026, 10, 15).getTime();
const GE = 3.4;

const leveled = (key: string, level: number, dates: number[] = []): ParentCompetencyArea => ({
  key,
  label: key,
  status: "level",
  level,
  strengths: [],
  workingOn: [],
  pieces: dates.map((date) => ({ kind: "writing", title: "Essay", date })),
});
const notEnough = (key: string): ParentCompetencyArea => ({
  key,
  label: key,
  status: "not_enough",
  strengths: [],
  workingOn: [],
  pieces: [],
});
const rated: ParentCompetencyArea = {
  key: "reading_fluency",
  label: "Reading fluency",
  status: "rated",
  parts: [{ key: "accuracy", label: "Accuracy", rating: "proficient" }],
};

const line = (areas: ParentCompetencyArea[]) => readingRollupLine("Kai", NOV, 3, GE, areas);

describe("meetsGrade", () => {
  test("uses the table's half-year rounding: on grade and ahead meet, behind does not", () => {
    expect(meetsGrade(3.5, GE)).toBe(true); // 0.1 rounds to on grade
    expect(meetsGrade(4, GE)).toBe(true); // ½ year ahead
    expect(meetsGrade(3, GE)).toBe(false); // -0.4 rounds to "½ year behind"
  });
});

describe("readingRollupLine", () => {
  test("all three areas meet", () => {
    const l = line([leveled("rc", 4), leveled("w", 4.5), leveled("ct", 5), rated]);
    expect(l?.text).toBe("As of November, Kai's work meets or exceeds 3rd grade expectations in all 3 areas.");
    expect(l?.kind === "count" && l.allMet).toBe(true);
  });

  test("some of three meet, and none of three", () => {
    expect(line([leveled("rc", 4), leveled("w", 2), leveled("ct", 2)])?.text).toBe(
      "As of November, Kai's work meets or exceeds 3rd grade expectations in 1 of 3 areas.",
    );
    const none = line([leveled("rc", 2), leveled("w", 2), leveled("ct", 1.5)]);
    expect(none?.text).toBe("As of November, Kai's work meets or exceeds 3rd grade expectations in none of the 3 areas.");
    expect(none?.kind === "count" && none.allMet).toBe(false);
  });

  test("two areas with a level: both, one, neither, with enough work so far", () => {
    expect(line([leveled("rc", 4), leveled("w", 4), notEnough("ct")])?.text).toBe(
      "As of November, Kai's work meets or exceeds 3rd grade expectations in both areas with enough work so far.",
    );
    expect(line([leveled("rc", 4), leveled("w", 2), notEnough("ct")])?.text).toBe(
      "As of November, Kai's work meets or exceeds 3rd grade expectations in 1 of the 2 areas with enough work so far.",
    );
    expect(line([leveled("rc", 2), leveled("w", 2), notEnough("ct")])?.text).toBe(
      "As of November, Kai's work meets or exceeds 3rd grade expectations in neither area with enough work so far.",
    );
  });

  test("one or no area with a level says there isn't enough to compare", () => {
    const thin = "As of November, not enough work in Rabbithole to compare. Kai's teachers have the whole picture.";
    expect(line([leveled("rc", 4), notEnough("w"), notEnough("ct")])?.text).toBe(thin);
    expect(line([notEnough("rc"), notEnough("w"), rated])?.text).toBe(thin);
    expect(line([])?.kind).toBe("thin");
  });

  test("rated areas never count, even beside two levels", () => {
    expect(readingRollupCounts([leveled("rc", 4), leveled("w", 4), rated], GE)).toEqual({ met: 2, counted: 2, graded: 2 });
    expect(line([leveled("rc", 4), leveled("w", 4), rated])?.text).toBe(
      "As of November, Kai's work meets or exceeds 3rd grade expectations in both areas.",
    );
  });

  test("no line without an enrolled grade, and kindergarten reads as a word", () => {
    expect(readingRollupLine("Kai", NOV, null, null, [leveled("rc", 4), leveled("w", 4)])).toBeNull();
    expect(readingRollupLine("Kai", NOV, 0, 0.4, [leveled("rc", 1), leveled("w", 1)])?.text).toBe(
      "As of November, Kai's work meets or exceeds kindergarten expectations in both areas.",
    );
  });

  test("no trend words in any state", () => {
    const states = [
      line([leveled("rc", 4), leveled("w", 4), leveled("ct", 4)]),
      line([leveled("rc", 2), leveled("w", 2), notEnough("ct")]),
      line([notEnough("rc")]),
    ];
    for (const l of states) expect(l?.text).not.toMatch(/behind|on track|schedule|catching up/i);
  });
});

describe("the snapshot sentence", () => {
  test("the snapshot starts at the earliest piece, or says November", () => {
    const nov3 = new Date(2026, 10, 3, 12).getTime();
    const nov9 = new Date(2026, 10, 9, 12).getTime();
    const writing: ParentCompetencyArea = { ...leveled("w", 4), traits: [leveled("ideas", 4, [nov3])] } as ParentCompetencyArea;
    expect(levelsStartAt([leveled("rc", 4, [nov9]), writing, rated])).toBe(nov3);
    expect(levelsStartAt([notEnough("rc")])).toBeNull();
    expect(levelsSnapshotLine("Kai", nov3)).toBe(
      "Levels are a snapshot of Kai's work since Nov 3; how they change over the year will show here once there are a few months of work.",
    );
    expect(levelsSnapshotLine("Kai", null)).toContain("since November;");
  });
});

describe("readingHomeCard", () => {
  const card = (areas: ParentCompetencyArea[]) => readingHomeCard("Kai", NOV, 3, GE, areas);

  test("all three meet: green dot, just the month underneath", () => {
    expect(card([leveled("rc", 4), leveled("w", 4), leveled("ct", 5), rated])).toEqual({
      headline: "All 3 areas",
      headlineNote: null,
      dot: { text: "meet or exceed 3rd grade expectations", atOrAboveGrade: true },
      sub: "As of November",
    });
  });

  test("some or none of three: gray dot, and the full page holds each level", () => {
    const some = card([leveled("rc", 4), leveled("w", 4), leveled("ct", 2)]);
    expect(some.headline).toBe("2 of 3 areas");
    expect(some.dot?.atOrAboveGrade).toBe(false);
    expect(some.sub).toBe("As of November · each area's level is on the full page");
    expect(card([leveled("rc", 2), leveled("w", 2), leveled("ct", 2)]).headline).toBe("None of the 3 areas");
  });

  test("two areas leveled: both, 1 of 2, neither, counting areas with enough work so far", () => {
    const both = card([leveled("rc", 4), leveled("w", 4), notEnough("ct")]);
    expect(both.headline).toBe("Both areas");
    expect(both.dot).toEqual({ text: "meet or exceed 3rd grade expectations", atOrAboveGrade: true });
    expect(both.sub).toBe("As of November · counting areas with enough work so far");
    expect(card([leveled("rc", 4), leveled("w", 2), notEnough("ct")]).headline).toBe("1 of 2 areas");
    const neither = card([leveled("rc", 2), leveled("w", 2), notEnough("ct")]);
    expect(neither.headline).toBe("Neither area");
    expect(neither.dot?.text).toBe("meets or exceeds 3rd grade expectations");
    expect(neither.sub).toBe(
      "As of November · counting areas with enough work so far · each area's level is on the full page",
    );
  });

  test("one or no area leveled, or no grade: not enough work yet, no dot", () => {
    const thin = { headline: "Not enough work yet", headlineNote: null, dot: null, sub: "Kai's teachers have the whole picture." };
    expect(card([leveled("rc", 4), notEnough("w"), rated])).toEqual(thin);
    expect(card([])).toEqual(thin);
    expect(readingHomeCard("Kai", NOV, null, null, [leveled("rc", 4), leveled("w", 4)])).toEqual(thin);
  });
});
