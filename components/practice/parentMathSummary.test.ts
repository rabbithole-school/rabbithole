import { describe, expect, it } from "vitest";
import type { DomainPortrait, MathPortrait } from "@/convex/mathPortrait";
import type { GradeStandards } from "@/convex/lib/practice/standardsShown";
import {
  commonCorePlainLine,
  commonCoreStatusText,
  mathHomeCard,
  parentMathSummary,
  standardsOnSchedule,
} from "./parentMathDisplay";

// November: 40% of the school year has run; a 3rd grader's grade equivalent is 3.4.
const NOV = new Date(2026, 10, 15).getTime();

const area = (domain: string, gradeValue: number | null, fluentSkills: number): DomainPortrait =>
  ({ domain, label: domain, gradeValue, fluentSkills, placementSkills: 0 }) as unknown as DomainPortrait;

const standards = (shown: number, total = 10): GradeStandards => ({
  gradeRank: 3,
  grade: "3",
  shown,
  shownInDailyWork: shown,
  total,
  standards: [],
});

const portrait = (domains: DomainPortrait[], level: number | null, std?: GradeStandards): MathPortrait =>
  ({
    domains,
    monthsCovered: 6,
    asOfMs: NOV,
    overall: {
      level: level === null ? null : { value: level },
      enrolledGradeRank: 3,
      standards: std ? [std] : [],
      pace: null,
    },
  }) as unknown as MathPortrait;

describe("Common Core line", () => {
  it("is on schedule at the year's share, complete at the total, not yet below", () => {
    expect(standardsOnSchedule(standards(4), NOV)).toBe(true);
    expect(standardsOnSchedule(standards(3), NOV)).toBe(false);
    expect(commonCoreStatusText(standards(10), NOV)).toEqual({
      status: "Already completed",
      sentence: "grade 3 math standards (10/10 complete)",
      onTrack: true,
    });
    expect(commonCoreStatusText(standards(3), NOV).status).toBe("Not yet on schedule to complete");
  });
});

describe("parentMathSummary", () => {
  it("leads with the overall level from two solid areas, and shows any Common Core line", () => {
    const s = parentMathSummary(portrait([area("a", 4.5, 10), area("b", 4.7, 12)], 4.6, standards(3)));
    expect(s.headline).toEqual({ label: null, level: 4.6, levelText: "Grade 4.6", distance: { text: "1.2 years ahead", ahead: true } });
    expect(s.commonCoreShown).toBe(true);
  });

  it("falls back to the one solid area, and hides a not-on-schedule line there", () => {
    const s = parentMathSummary(portrait([area("Whole-number arithmetic", 5.1, 10), area("b", 2, 3)], 4.6, standards(3)));
    expect(s.overallLevel).toBeNull();
    expect(s.headline).toEqual({
      label: "Whole-number arithmetic",
      level: 5.1,
      levelText: "5.1",
      distance: { text: "1.7 years ahead", ahead: true },
    });
    expect(s.commonCoreShown).toBe(false);
    expect(parentMathSummary(portrait([area("a", 5.1, 10)], 4.6, standards(5))).commonCoreShown).toBe(true);
  });

  it("never picks among several solid areas when the overall level is missing", () => {
    const s = parentMathSummary(portrait([area("a", 5.1, 10), area("b", 6, 12)], null, standards(5)));
    expect(s.solid).toBe(true);
    expect(s.overallLevel).toBeNull();
    expect(s.headline).toBeNull();
  });

  it("has no headline with no solid area", () => {
    const s = parentMathSummary(portrait([area("a", 4, 3)], 4, standards(9)));
    expect(s.solid).toBe(false);
    expect(s.headline).toBeNull();
    expect(s.commonCoreShown).toBe(false);
  });
});

describe("mathHomeCard", () => {
  it("overall level: plain headline, a green dot when ahead, the Common Core line in gray", () => {
    expect(mathHomeCard(portrait([area("a", 4.5, 10), area("b", 4.7, 12)], 4.6, standards(7, 16)))).toEqual({
      headline: "Grade 4.6",
      headlineNote: null,
      dot: { text: "1.2 years ahead of 3rd grade in November", atOrAboveGrade: true },
      sub: "On schedule for 3rd grade standards · 7 of 16 shown",
    });
  });

  it("behind: gray dot; on grade reads as at grade", () => {
    const behind = mathHomeCard(portrait([area("a", 1, 10), area("b", 1.4, 12)], 1.2, standards(3)));
    expect(behind.dot).toEqual({ text: "2.2 years behind 3rd grade in November", atOrAboveGrade: false });
    expect(behind.sub).toBe("Not yet on schedule for 3rd grade standards · 3 of 10 shown");
    const onGrade = mathHomeCard(portrait([area("a", 3.4, 10), area("b", 3.4, 12)], 3.4, standards(10)));
    expect(onGrade.dot).toEqual({ text: "On grade for 3rd grade in November", atOrAboveGrade: true });
    expect(onGrade.sub).toBe("Already completed 3rd grade standards · 10 of 10 shown");
  });

  it("one solid area: its level, its name in small after it", () => {
    const c = mathHomeCard(portrait([area("Whole-number arithmetic", 5.1, 10), area("b", 2, 3)], null, standards(3)));
    expect(c.headline).toBe("Grade 5.1");
    expect(c.headlineNote).toBe("whole-number arithmetic");
    expect(c.dot?.text).toBe("1.7 years ahead of 3rd grade in November");
    expect(c.sub).toBeNull(); // not on schedule, one solid area: the page hides the line
  });

  it("no solid area: not enough math yet, no dot", () => {
    expect(mathHomeCard(portrait([area("a", 4, 3)], 4, standards(9)))).toEqual({
      headline: "Not enough math yet",
      headlineNote: null,
      dot: null,
      sub: null,
    });
  });

  it("several solid areas and no overall level: points to the Math page", () => {
    const c = mathHomeCard(portrait([area("a", 5.1, 10), area("b", 6, 12)], null, standards(5)));
    expect(c.headline).toBe("Levels by area are on the Math page");
    expect(c.dot).toBeNull();
  });

  it("plain Common Core line names kindergarten as a word", () => {
    expect(commonCorePlainLine({ ...standards(2), gradeRank: 0, grade: "K" }, NOV)).toBe(
      "Not yet on schedule for kindergarten standards · 2 of 10 shown",
    );
  });
});
