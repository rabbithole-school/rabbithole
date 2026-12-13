import { describe, expect, test } from "vitest";
import {
  areaSourcesClause,
  areaTermClause,
  checkDraft,
  fluentSkillItem,
  gradeAdjective,
  mathPaceLines,
  monthsInWords,
  overallMathEvidence,
  overallMathSourceLine,
  SOURCE_SPLIT_MOSTLY,
  SOURCE_SPLIT_ALMOST_ALL_MINORITY,
  sourceSplitPhrase,
  termFluencyLine,
  withArticle,
} from "../lib/parentReport";
import type { LearnedPace, MathLevel } from "../lib/practice/frontierGrade";

/**
 * The overall-math evidence lines a Math parent report gets: where the
 * picture comes from and pace for the term. Where the child stands is the
 * Skills block's (parentReportSkills.test.ts).
 */

const level = (value: number, over: Partial<MathLevel> = {}): MathLevel => ({
  value,
  baseValue: 0,
  dailyValue: value / 2,
  placementValue: value / 2,
  dailySkills: 40,
  placementSkills: 25,
  solidThroughRank: Math.floor(value) - 1,
  bands: [],
  ...over,
});

const pace = (over: Partial<LearnedPace> = {}): LearnedPace => ({
  learnedMonths: 7,
  knownMonths: 4,
  learnedSkills: 20,
  knownSkills: 12,
  schoolMonths: 3,
  pace: 7 / 3,
  ...over,
});

describe("the overall group without a level", () => {
  test("no level: no lines", () => {
    expect(overallMathEvidence(null, pace())).toEqual([]);
  });
});

describe("where the picture comes from", () => {
  test("the split in words, then both counts", () => {
    expect(overallMathSourceLine(level(4))).toBe(
      "Where this picture comes from: about half from daily practice and half from the placement check-in (40 skills observed in daily practice work, 25 skills credited from the placement check-in).",
    );
  });

  test("one source only", () => {
    expect(overallMathSourceLine(level(4, { placementSkills: 0, dailySkills: 1 }))).toBe(
      "Where this picture comes from: all from daily practice (1 skill observed in daily practice work).",
    );
    expect(overallMathSourceLine(level(4, { dailySkills: 0 }))).toBe(
      "Where this picture comes from: all from the placement check-in (25 skills credited from the placement check-in).",
    );
  });

  test("almost all: one source under 10% of the credited skills", () => {
    expect(SOURCE_SPLIT_ALMOST_ALL_MINORITY).toBe(0.1);
    expect(sourceSplitPhrase(9, 91)).toBe("almost all from the placement check-in");
    expect(sourceSplitPhrase(10, 90)).toBe("mostly from the placement check-in");
    expect(sourceSplitPhrase(91, 9)).toBe("almost all from daily practice");
    expect(sourceSplitPhrase(90, 10)).toBe("mostly from daily practice");
  });

  test("the split's cut-offs: about half from 35% to 65% of skills from daily practice", () => {
    expect(SOURCE_SPLIT_MOSTLY).toBe(0.65);
    expect(sourceSplitPhrase(66, 34)).toBe("mostly from daily practice");
    expect(sourceSplitPhrase(65, 35)).toBe("about half from daily practice and half from the placement check-in");
    expect(sourceSplitPhrase(50, 50)).toBe("about half from daily practice and half from the placement check-in");
    expect(sourceSplitPhrase(35, 65)).toBe("about half from daily practice and half from the placement check-in");
    expect(sourceSplitPhrase(34, 66)).toBe("mostly from the placement check-in");
    expect(sourceSplitPhrase(5, 172)).toBe("almost all from the placement check-in");
    expect(sourceSplitPhrase(1, 0)).toBe("all from daily practice");
    expect(sourceSplitPhrase(0, 1)).toBe("all from the placement check-in");
    expect(sourceSplitPhrase(0, 0)).toBeNull();
    expect(overallMathSourceLine(level(4, { dailySkills: 0, placementSkills: 0 }))).toBeNull();
  });
});

describe("pace", () => {
  test("months round to whole or half months", () => {
    expect(monthsInWords(0.2)).toBe("less than half a month");
    expect(monthsInWords(0.6)).toBe("about half a month");
    expect(monthsInWords(1.1)).toBe("about 1 month");
    expect(monthsInWords(3.3)).toBe("about 3 and a half months");
    expect(monthsInWords(6.8)).toBe("about 7 months");
  });

  test("faster than the expected pace, with what was already known", () => {
    expect(mathPaceLines(pace())).toEqual([
      "Pace: about 7 months of new math learned in about 3 months of school, faster than the expected pace of one month of curriculum per month of school.",
      "Already known: about 4 months of curriculum were skills the child already knew and has now shown this term. These are not new learning.",
    ]);
  });

  test("about the expected pace, and no already-known line when it rounds to nothing", () => {
    const lines = mathPaceLines(pace({ learnedMonths: 3.3, schoolMonths: 3, pace: 1.1, knownMonths: 0.1 }));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/, about the expected pace of one month/);
  });

  test("slower than the expected pace", () => {
    expect(mathPaceLines(pace({ learnedMonths: 1.5, schoolMonths: 3, pace: 0.5 }))[0]).toMatch(
      /about 1 and a half months of new math learned in about 3 months of school, slower than the expected pace/,
    );
  });

  test("a child who joined partway through the term: the window is said first, the pace lines follow unchanged", () => {
    const lines = mathPaceLines(pace(), "2026-11-01");
    expect(lines[0]).toMatch(/^Joined: .*2026-11-01.*only the time since then/);
    expect(lines.slice(1)).toEqual(mathPaceLines(pace()));
    expect(mathPaceLines(null, "2026-11-01")[0]).toMatch(/^Joined:/);
  });

  test("the band edges: 1.25 is faster, 0.75 is about expected", () => {
    expect(mathPaceLines(pace({ pace: 1.25 }))[0]).toMatch(/faster than/);
    expect(mathPaceLines(pace({ pace: 0.75 }))[0]).toMatch(/about the expected pace/);
  });

  test("under the fluent-skill floor: the count stated, too few for a pace, and no pace", () => {
    expect(mathPaceLines(pace({ learnedSkills: 4, knownSkills: 3 }))).toEqual([
      "Pace: 7 skills reached fluency in daily practice this term, too few to state a pace. Say nothing about pace, and nothing about how much the child practised: few new fluent skills can also mean the child spent the term reviewing skills already known.",
    ]);
    expect(mathPaceLines(pace({ learnedSkills: 1, knownSkills: 0 }))[0]).toMatch(/ 1 skill reached fluency/);
    expect(mathPaceLines(null)).toEqual([
      "Pace: 0 skills reached fluency in daily practice this term, too few to state a pace. Say nothing about pace, and nothing about how much the child practised: few new fluent skills can also mean the child spent the term reviewing skills already known.",
    ]);
    // At the floor the pace is stated.
    expect(mathPaceLines(pace({ learnedSkills: 5, knownSkills: 3 }))[0]).toMatch(/^Pace: about/);
  });

  test("withheld when the term is too short for a rate", () => {
    expect(mathPaceLines(pace({ pace: null }))).toEqual([
      "Pace: too little of the term has passed to state a pace. Say nothing about pace.",
    ]);
  });

  test("the whole group, in order", () => {
    const lines = overallMathEvidence(level(3.5, { solidThroughRank: 2 }), pace({ learnedSkills: 2, knownSkills: 1 }));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Where this picture comes from/);
    expect(lines[1]).toMatch(/^Pace: 3 skills reached fluency .* too few to state a pace/);
  });
});

describe("draft check on pace wording", () => {
  test("a multiplier or percentage pace is flagged; months and arithmetic are not", () => {
    const flagged = /multiplier or percentage/;
    expect(checkDraft("Ada is learning at 2x the expected pace.").join("\n")).toMatch(flagged);
    expect(checkDraft("Ada is learning at 2.3 times the standard pace.").join("\n")).toMatch(flagged);
    expect(checkDraft("Ada learns twice the expected pace.").join("\n")).toMatch(flagged);
    expect(checkDraft("Ada worked at 150% of the expected pace.").join("\n")).toMatch(flagged);
    expect(checkDraft("Ada learned about 7 months of new math in about 3 months of school.").join("\n")).not.toMatch(flagged);
    expect(checkDraft("Ada can now solve 3 x 4 in her head.", "she/her").join("\n")).not.toMatch(flagged);
  });
});

describe("review findings: few fluent skills, draft checks, joined line", () => {
  test("few newly fluent skills is stated as a count, never as little practice", () => {
    const [line] = mathPaceLines(pace({ learnedSkills: 4, knownSkills: 3 }));
    expect(line).not.toMatch(/little (math )?practice/i);
    expect(line).toMatch(/\b7 skills\b/);
    expect(line).toMatch(/say nothing about pace/i);
  });
  test("decimal grades and multipliers in other word orders are flagged", () => {
    for (const bad of ["She works at a 6.9-grade level.", "Ada is at 6.9 grade in fractions.", "Ada learns twice as fast as expected.", "Ada moves two times as fast.", "Ada learns 1.5x faster than expected."]) {
      expect(checkDraft(bad, "she/her").length, bad).toBeGreaterThan(0);
    }
    for (const fine of ["Ada works on grade 6 fractions.", "Ada is working on sixth grade skills.", "Ada learned about 4 and a half months of new math in about 3 months of school."]) {
      expect(checkDraft(fine, "she/her"), fine).toEqual([]);
    }
  });
  test("a mid-term joiner with nothing credited still gets the Joined line", () => {
    expect(overallMathEvidence(null, null, "2026-11-01")[0]).toMatch(/^Joined: .*2026-11-01/);
    expect(overallMathEvidence(null, null)).toEqual([]);
  });
});

describe("grade words", () => {
  test("grade adjectives", () => {
    expect(gradeAdjective(0)).toBe("kindergarten");
    expect(gradeAdjective(7)).toBe("seventh-grade");
    expect(gradeAdjective(13)).toBe("grade-13");
  });

  test("the article before a grade word", () => {
    expect(withArticle("eighth-grade level")).toBe("an eighth-grade level");
    expect(withArticle("eleventh-grade skill")).toBe("an eleventh-grade skill");
    expect(withArticle("seventh-grade level")).toBe("a seventh-grade level");
    expect(withArticle("kindergarten level")).toBe("a kindergarten level");
    expect(withArticle("grade-8 level")).toBe("a grade-8 level");
  });
});

describe("each math area's sources and term", () => {
  test("sources: both, daily only, placement only, none", () => {
    expect(areaSourcesClause(12, 5)).toBe("12 skills shown in daily practice and 5 credited from the placement check-in.");
    expect(areaSourcesClause(1, 0)).toBe("1 skill shown in daily practice.");
    expect(areaSourcesClause(0, 1)).toBe("1 skill credited from the placement check-in.");
    expect(areaSourcesClause(0, 0)).toBeNull();
  });

  test("the term's split with zero on either side", () => {
    expect(areaTermClause(0, 0)).toBe("This term: no skills in this area turned fluent.");
    expect(areaTermClause(2, 0)).toBe("This term: 2 skills new to the child this term reached fluency.");
    expect(areaTermClause(0, 1)).toBe(
      "This term: 1 skill reached fluency, all skills the child already knew and has now shown. None were new learning.",
    );
    expect(areaTermClause(1, 1)).toBe(
      "This term: 1 skill new to the child this term reached fluency, along with 1 skill the child already knew and has now shown.",
    );
  });

});

describe("the term's fluent skills", () => {
  test("the count, split into learned and already known", () => {
    expect(termFluencyLine(0, 0)).toBeNull();
    expect(termFluencyLine(3, 0)).toBe("3 skills reached fluency in daily practice this term, all new to the child this term.");
    expect(termFluencyLine(0, 1)).toBe(
      "1 skill reached fluency in daily practice this term, all skills the child already knew and has now shown. None were new learning.",
    );
    expect(termFluencyLine(5, 7)).toBe(
      "12 skills reached fluency in daily practice this term: 5 new to the child this term and 7 the child already knew and has now shown.",
    );
  });

  test("each skill is marked new or already known", () => {
    expect(fluentSkillItem("Add unlike fractions", "4", true, "Oct 3")).toBe("Add unlike fractions (grade 4 skill): new to the child this term, fluent Oct 3");
    expect(fluentSkillItem("Count to 100", undefined, false, "Sep 9")).toBe("Count to 100: already known, now shown, fluent Sep 9");
  });
});
