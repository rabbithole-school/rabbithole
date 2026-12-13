import { describe, expect, it } from "vitest";
import type { SchoolClosure } from "./schoolClosures";
import {
  CLASS_DAYS_IN_LAST_SCHOOL_MONTH,
  CLASS_DAYS_PER_SCHOOL_MONTH,
  classDaysBetween,
  classDaysWindowStart,
  closuresOutsideTerms,
  isClassDay,
  schoolMonthsBetween,
} from "./schoolMonths";

const winterBreak: SchoolClosure = {
  startDayKey: "2026-12-21",
  endDayKey: "2027-01-01",
  label: "Winter break",
  kind: "holiday",
};

describe("school months on class days", () => {
  it("counts weekdays no closure covers", () => {
    expect(isClassDay("2026-12-18", [])).toBe(true); // a Friday
    expect(isClassDay("2026-12-19", [])).toBe(false); // a Saturday
    expect(isClassDay("2026-12-22", [winterBreak])).toBe(false);
  });

  it("reads a month with no closures as about one school month", () => {
    // 2026-11-02 (Mon) to 2026-11-30 (Mon): 21 weekdays.
    expect(classDaysBetween("2026-11-02", "2026-11-30", [])).toBe(21);
    expect(schoolMonthsBetween("2026-11-02", "2026-11-30", [])).toBeCloseTo(21 / CLASS_DAYS_PER_SCHOOL_MONTH);
  });

  it("leaves winter break out of the months of school", () => {
    expect(classDaysBetween("2026-12-14", "2027-01-08", [])).toBe(20);
    expect(classDaysBetween("2026-12-14", "2027-01-08", [winterBreak])).toBe(10);
  });

  it("walks the last school month back past a break", () => {
    const start = classDaysWindowStart("2027-01-08", [winterBreak])!;
    expect(classDaysBetween(start, "2027-01-08", [winterBreak])).toBe(CLASS_DAYS_IN_LAST_SCHOOL_MONTH);
    // Without the break the same 22 class days start two weeks later.
    expect(start < classDaysWindowStart("2027-01-08", [])!).toBe(true);
  });

  it("finds no window when the calendar holds no class", () => {
    const closedAllYear: SchoolClosure = { ...winterBreak, startDayKey: "2025-01-01", endDayKey: "2027-12-31" };
    expect(classDaysWindowStart("2026-12-10", [closedAllYear])).toBeNull();
  });
});

describe("days outside every term", () => {
  const fall = { startDayKey: "2026-08-11", endDayKey: "2026-12-18" };
  const spring = { startDayKey: "2027-01-05", endDayKey: "2027-05-26" };
  const nextFall = { startDayKey: "2027-08-11", endDayKey: "2027-12-17" };

  it("closes before the first term, between terms and after the last", () => {
    const closures = closuresOutsideTerms([spring, fall]);
    expect(closures.map((c) => [c.startDayKey, c.endDayKey])).toEqual([
      ["0000-01-01", "2026-08-10"],
      ["2026-12-19", "2027-01-04"],
      ["2027-05-27", "9999-12-31"],
    ]);
    expect(isClassDay("2026-08-10", closures)).toBe(false); // a Monday before school
    expect(isClassDay("2026-08-11", closures)).toBe(true);
    expect(isClassDay("2027-05-26", closures)).toBe(true);
    expect(isClassDay("2027-05-27", closures)).toBe(false);
  });

  it("joins overlapping and back-to-back terms into one stretch", () => {
    const closures = closuresOutsideTerms([
      { startDayKey: "2027-01-05", endDayKey: "2027-03-12" },
      { startDayKey: "2027-03-13", endDayKey: "2027-05-26" },
      { startDayKey: "2027-02-01", endDayKey: "2027-02-12" },
    ]);
    expect(closures.map((c) => [c.startDayKey, c.endDayKey])).toEqual([
      ["0000-01-01", "2027-01-04"],
      ["2027-05-27", "9999-12-31"],
    ]);
  });

  it("leaves a school with no terms on weekdays minus closures", () => {
    expect(closuresOutsideTerms([])).toEqual([]);
  });

  it("counts no summer weekday in a window that spans summer", () => {
    // May 3–26 is 18 weekdays and Aug 11–20 is 8; the 54 summer weekdays between drop out.
    expect(classDaysBetween("2027-05-03", "2027-08-20", closuresOutsideTerms([spring, nextFall]))).toBe(26);
    expect(classDaysBetween("2027-05-03", "2027-08-20", [])).toBe(80);
  });
});
