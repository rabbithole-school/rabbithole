import { describe, expect, it } from "vitest";
import {
  MIN_ITEMS_FOR_PACE,
  PACE_READ_FAILED,
  SCORED_PACE_READ_FAILED,
  formatPace,
  paceCellReadout,
  paceReading,
  scoredPaceCellReadout,
} from "./paceLens";

describe("paceReading", () => {
  it("divides months learned by months of school", () => {
    const reading = paceReading({ learnedMonths: 3, learned: 6, known: 4, schoolMonths: 1 });
    expect(reading.pace).toBeCloseTo(3);
    expect(reading.withheld).toBeNull();
  });

  it("counts known items toward the floor but never toward the months", () => {
    const reading = paceReading({ learnedMonths: 0, learned: 0, known: MIN_ITEMS_FOR_PACE, schoolMonths: 1 });
    expect(reading.pace).toBe(0);
  });

  it("withholds a pace resting on fewer items than the floor", () => {
    const reading = paceReading({ learnedMonths: 2, learned: 3, known: 1, schoolMonths: 1 });
    expect(reading.pace).toBeNull();
    expect(reading.withheld).toBe("few_items");
  });

  it("withholds a pace for a scholar who joined inside the month", () => {
    const reading = paceReading({ learnedMonths: 2, learned: 9, known: 0, schoolMonths: 0.5 });
    expect(reading.withheld).toBe("short_window");
  });
});

describe("pace words", () => {
  it("formats the multiplier", () => {
    expect(formatPace(0)).toBe("0×");
    expect(formatPace(1)).toBe("1×");
    expect(formatPace(1.44)).toBe("1.4×");
    expect(formatPace(12.6)).toBe("13×");
  });

  it("says what a pace rests on", () => {
    const reading = paceReading({ learnedMonths: 1.4, learned: 7, known: 3, schoolMonths: 1 });
    expect(paceCellReadout("math", reading)).toBe(
      "1.4× pace, about 1.4 months of material learned in 1 month of school, from 7 skills new to them; 3 more went fluent already known",
    );
  });

  it("says why a cell has no pace", () => {
    const reading = paceReading({ learnedMonths: 1, learned: 2, known: 1, schoolMonths: 1 });
    expect(paceCellReadout("science", reading)).toBe(
      `no pace yet: it needs ${MIN_ITEMS_FOR_PACE} ideas newly shown in the last school month, and there are 3`,
    );
  });

  it("says a failed read failed, instead of blaming the evidence", () => {
    expect(paceCellReadout("math", PACE_READ_FAILED)).toBe("the pace couldn't be read just now; reload to try again");
  });

  it("stars a science pace and says why", () => {
    const reading = paceReading({ learnedMonths: 3, learned: 9, known: 0, schoolMonths: 1 });
    expect(paceCellReadout("science", reading)).toBe(
      "3× pace*, about 3 months of material learned in 1 month of school, from 9 ideas shown for the first time " +
        "(*we don't run check-ins for science, so this may be unreliable)",
    );
  });
});

describe("scoredPaceCellReadout", () => {
  // Midday in Hawaii, so the date reads the same across US time zones.
  const DEC_1 = Date.UTC(2026, 11, 1, 22);
  const MAY_3 = Date.UTC(2027, 4, 3, 22);
  const base = {
    withheld: null,
    fromAt: DEC_1,
    toAt: MAY_3,
    earliestAt: null,
  } as const;

  it("says how much material moved between which two scorings", () => {
    expect(scoredPaceCellReadout({ ...base, pace: 1.4, learnedMonths: 7.2, schoolMonths: 5.1 })).toBe(
      "1.4× pace, about 7.2 months of material in 5.1 months of school between the scorings on Dec 1 and May 3",
    );
  });

  it("a later scoring that read lower is 0×, said plainly", () => {
    expect(scoredPaceCellReadout({ ...base, pace: 0, learnedMonths: -3.3, schoolMonths: 5.1 })).toBe(
      "0× pace: the level read no higher between the scorings on Dec 1 and May 3",
    );
  });

  it("withheld readings say what pace needs", () => {
    const none = { ...base, pace: null, learnedMonths: 0, schoolMonths: 0, fromAt: null, toAt: null };
    expect(scoredPaceCellReadout({ ...none, withheld: "no_history", earliestAt: DEC_1 })).toBe(
      "no pace yet: pace compares two scorings with the same rubric at least 5 school months apart, and the first was on Dec 1",
    );
    expect(scoredPaceCellReadout({ ...none, withheld: "no_history" })).toBe(
      "no pace yet: pace compares two scorings with the same rubric at least 5 school months apart",
    );
    expect(scoredPaceCellReadout({ ...none, withheld: "few_parts", parts: { have: 2, need: 4 } })).toBe(
      "no pace yet: this averages its parts' paces and needs 4 of them, with 2 so far",
    );
    expect(scoredPaceCellReadout(SCORED_PACE_READ_FAILED)).toBe(
      "the pace couldn't be read just now; reload to try again",
    );
  });

  it("a roll-up names how many parts it averages", () => {
    expect(
      scoredPaceCellReadout({
        ...base,
        pace: 2,
        learnedMonths: 10,
        schoolMonths: 5,
        fromAt: null,
        toAt: null,
        parts: { have: 5, need: 4 },
      }),
    ).toBe("2× pace, the average of its 5 parts");
  });
});
