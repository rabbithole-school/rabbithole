import { describe, expect, test } from "vitest";
import {
  SCIENCE_SHOWN_FROM,
  expectationState,
  scienceBandForGrade,
  scienceBandLabel,
  scienceBandOf,
  scienceLadderLevel,
  scienceShownAtLevel,
  scienceStrandOf,
  type ScienceBand,
} from "./scienceStanding";

describe("scienceBandOf", () => {
  test("reads the band off K–5 and middle-school codes", () => {
    expect(scienceBandOf("K-PS2-1")).toBe("K");
    expect(scienceBandOf("3-LS4-3")).toBe("3");
    expect(scienceBandOf("5-ESS1-2")).toBe("5");
    expect(scienceBandOf("MS-ETS1-4")).toBe("MS");
  });

  test("has no band for high school, the K–2 engineering band, or other subjects", () => {
    expect(scienceBandOf("HS-LS1-1")).toBeNull();
    expect(scienceBandOf("K-2-ETS1-1")).toBeNull();
    expect(scienceBandOf("3-5-ETS1-2")).toBeNull();
    expect(scienceBandOf("3.NF.1")).toBeNull();
    expect(scienceBandOf(undefined)).toBeNull();
  });
});

describe("scienceBandForGrade", () => {
  test("maps grades to bands, middle school shared by 6–8", () => {
    expect(scienceBandForGrade("K")).toBe("K");
    expect(scienceBandForGrade("tk")).toBe("K");
    expect(scienceBandForGrade("4")).toBe("4");
    expect(scienceBandForGrade("6")).toBe("MS");
    expect(scienceBandForGrade("8")).toBe("MS");
    expect(scienceBandForGrade("9")).toBeNull();
    expect(scienceBandForGrade(null)).toBeNull();
  });

  test("labels", () => {
    expect(scienceBandLabel("K")).toBe("Kindergarten");
    expect(scienceBandLabel("3")).toBe("Grade 3");
    expect(scienceBandLabel("MS")).toBe("Middle school");
  });
});

describe("expectationState", () => {
  test("half a level under the bar counts as shown", () => {
    expect(SCIENCE_SHOWN_FROM).toBe(1.5);
    expect(expectationState({ bestLevel: 1.5, hasWrongIdea: false })).toBe("shown");
    expect(expectationState({ bestLevel: 1.49, hasWrongIdea: false })).toBe("seen");
  });

  test("a note at the bar outranks a wrong idea; a wrong idea outranks a note below it", () => {
    expect(expectationState({ bestLevel: 2.8, hasWrongIdea: true })).toBe("shown");
    expect(expectationState({ bestLevel: 1, hasWrongIdea: true })).toBe("wrong_idea");
    expect(expectationState({ bestLevel: null, hasWrongIdea: true })).toBe("wrong_idea");
    expect(expectationState({ bestLevel: null, hasWrongIdea: false })).toBe("not_seen");
  });

  test("a wrong idea a teacher marked addressed reads as seen", () => {
    expect(expectationState({ bestLevel: null, hasWrongIdea: false, hasAddressedWrongIdea: true })).toBe("seen");
    expect(expectationState({ bestLevel: null, hasWrongIdea: true, hasAddressedWrongIdea: true })).toBe("wrong_idea");
    expect(expectationState({ bestLevel: 2, hasWrongIdea: false, hasAddressedWrongIdea: true })).toBe("shown");
  });
});

describe("scienceStrandOf", () => {
  test("reads the strand off K–8 codes", () => {
    expect(scienceStrandOf("K-PS2-1")).toBe("PS");
    expect(scienceStrandOf("3-LS4-3")).toBe("LS");
    expect(scienceStrandOf("5-ESS1-2")).toBe("ESS");
    expect(scienceStrandOf("MS-ETS1-4")).toBe("ETS");
  });

  test("has no strand for codes with no band", () => {
    expect(scienceStrandOf("HS-LS1-1")).toBeNull();
    expect(scienceStrandOf("3-5-ETS1-2")).toBeNull();
    expect(scienceStrandOf("3.NF.1")).toBeNull();
    expect(scienceStrandOf(null)).toBeNull();
  });
});

// The band sizes the prod NGSS import has (Dec 2026): all of science, and
// physical science on its own.
const ALL: Record<ScienceBand, number> = { K: 10, "1": 9, "2": 11, "3": 15, "4": 14, "5": 13, MS: 59 };
const PS: Record<ScienceBand, number> = { K: 4, "1": 4, "2": 4, "3": 4, "4": 7, "5": 6, MS: 19 };
const all = (band: ScienceBand) => ALL[band];
const ps = (band: ScienceBand) => PS[band];

describe("scienceLadderLevel", () => {
  test("walks the bands in NGSS order, each weighed by its own count", () => {
    expect(scienceLadderLevel(0, all)).toBe(0);
    expect(scienceLadderLevel(5, all)).toBe(0.5);
    expect(scienceLadderLevel(10, all)).toBe(1);
    expect(scienceLadderLevel(16, all)).toBeCloseTo(1 + 6 / 9);
    // K–2 is 30; 7 more of grade 3's 15.
    expect(scienceLadderLevel(37, all)).toBeCloseTo(3 + 7 / 15);
  });

  test("one strand climbs on its own counts", () => {
    // Physical science K–3 is 16; 3 more of grade 4's 7.
    expect(scienceLadderLevel(19, ps)).toBeCloseTo(4 + 3 / 7);
    expect(scienceLadderLevel(2, ps)).toBe(0.5);
  });

  test("middle school is one band spread over grades 6–8", () => {
    // K–5 is 72; half of middle school's 59 is a grade and a half in.
    expect(scienceLadderLevel(72, all)).toBe(6);
    expect(scienceLadderLevel(72 + 59 / 2, all)).toBeCloseTo(7.5);
    expect(scienceLadderLevel(131, all)).toBe(9);
    expect(scienceLadderLevel(140, all)).toBe(9);
  });

  test("an empty band after the last one shown adds nothing", () => {
    const noMiddleSchool = (band: ScienceBand) => (band === "MS" ? 0 : ALL[band]);
    expect(scienceLadderLevel(72, noMiddleSchool)).toBe(6);
    // An empty band below what's shown is passed over: nothing in it to show.
    const noGrade2 = (band: ScienceBand) => (band === "2" ? 0 : ALL[band]);
    expect(scienceLadderLevel(19 + 15, noGrade2)).toBe(4);
  });

  test("is undone by scienceShownAtLevel", () => {
    for (const shown of [0, 4, 10, 23, 37, 51, 72, 90, 131]) {
      expect(scienceShownAtLevel(scienceLadderLevel(shown, all), all)).toBeCloseTo(shown);
    }
    // Grade 4 in December: K–3 is 45, plus half of grade 4's 14.
    expect(scienceShownAtLevel(4.5, all)).toBe(52);
    expect(scienceShownAtLevel(10, all)).toBe(131);
  });
});
