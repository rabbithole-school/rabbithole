import { describe, expect, it } from "vitest";
import { halfGradeText, halfYearsFromGrade } from "./competencyLevels";

describe("halfGradeText", () => {
  it("prints K below 1", () => {
    expect(halfGradeText(0)).toBe("K");
    expect(halfGradeText(0.5)).toBe("K");
  });
  it("prints whole and half grades", () => {
    expect(halfGradeText(1)).toBe("1");
    expect(halfGradeText(4.5)).toBe("4½");
    expect(halfGradeText(5)).toBe("5");
    expect(halfGradeText(9)).toBe("9");
  });
  it("rounds to the nearest half", () => {
    expect(halfGradeText(4.4)).toBe("4½");
    expect(halfGradeText(4.2)).toBe("4");
  });
});

describe("halfYearsFromGrade", () => {
  it("says on grade within a quarter year", () => {
    expect(halfYearsFromGrade(3.5, 3.4)).toEqual({ text: "On grade", ahead: false });
    expect(halfYearsFromGrade(3.2, 3.4)).toEqual({ text: "On grade", ahead: false });
  });
  it("counts halves ahead, in green", () => {
    expect(halfYearsFromGrade(5, 3.4)).toEqual({ text: "1½ years ahead", ahead: true });
    expect(halfYearsFromGrade(4.5, 3.4)).toEqual({ text: "1 year ahead", ahead: true });
    expect(halfYearsFromGrade(4, 3.4)).toEqual({ text: "½ year ahead", ahead: true });
    expect(halfYearsFromGrade(6, 3.4)).toEqual({ text: "2½ years ahead", ahead: true });
  });
  it("counts halves behind, never green", () => {
    expect(halfYearsFromGrade(3, 3.4)).toEqual({ text: "½ year behind", ahead: false });
    expect(halfYearsFromGrade(1.5, 3.4)).toEqual({ text: "2 years behind", ahead: false });
  });
});
