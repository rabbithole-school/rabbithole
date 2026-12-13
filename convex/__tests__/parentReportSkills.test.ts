import { describe, expect, test } from "vitest";
import type { Doc, Id } from "../_generated/dataModel";
import { buildCompetencyRows } from "../competencyScores";
import { HUMANITIES } from "../../shared/competencyFrameworks";
import { buildParentReportSystemPrompt, buildParentReportUserPrompt, checkDraft, type ParentReportEvidence } from "../lib/parentReport";
import {
  isReadingWritingReport,
  mathSkillsLines,
  readingWritingSkillsLines,
  withoutQuotes,
  type SkillsMathArea,
} from "../lib/parentReportSkills";

/**
 * The Skills block of a parent report: the levels the family's Math page and
 * the teacher's Skills tab show, worded by those pages' own rules.
 */

// Mid-November, local time (the grade equivalent reads Date.getMonth()): a
// third grader's grade equivalent is 3.4.
const NOV = new Date(2026, 10, 15).getTime();

const area = (over: Partial<SkillsMathArea> = {}): SkillsMathArea => ({
  label: "Fractions",
  gradeValue: 4.6,
  fluentSkills: 12,
  placementSkills: 4,
  ...over,
});

describe("math", () => {
  test("levels as whole grades with the page's distance and the page's figure", () => {
    const lines = mathSkillsLines({
      areas: [area(), area({ label: "Geometry", gradeValue: 3.6, fluentSkills: 9, placementSkills: 0, term: { learned: 2, known: 1 } })],
      overallLevel: 4.1,
      enrolledGradeRank: 3,
      asOfMs: NOV,
    });
    expect(lines).toEqual([
      "Across all math: a fourth-grade level, 0.7 years ahead of grade (the family's Math page shows Grade 4.1).",
      "Fractions: a fourth-grade level, 1.2 years ahead of grade (the Math page shows 4.6). 12 skills shown in daily practice and 4 credited from the placement check-in.",
      "Geometry: a third-grade level, 0.2 years ahead of grade (the Math page shows 3.6). 9 skills shown in daily practice. This term: 2 skills new to the child this term reached fluency, along with 1 skill the child already knew and has now shown.",
    ]);
  });

  test("a thin area states no level, and one solid area is not enough for the overall level", () => {
    const lines = mathSkillsLines({
      areas: [area(), area({ label: "Measurement", gradeValue: 5.2, fluentSkills: 3, placementSkills: 4 })],
      overallLevel: 4.8,
      enrolledGradeRank: 3,
      asOfMs: NOV,
    });
    expect(lines[0]).toMatch(/^Across all math: no overall level yet\./);
    expect(lines[2]).toBe(
      "Measurement: just getting started. The Math page shows no level for this area, so give none. 3 skills shown in daily practice and 4 credited from the placement check-in.",
    );
    expect(lines.join("\n")).not.toMatch(/fifth-grade|5\.2|4\.8/);
  });

  test("an area with no credited skill is not listed", () => {
    const lines = mathSkillsLines({
      areas: [area(), area({ label: "Probability", gradeValue: null, fluentSkills: 0, placementSkills: 0 })],
      overallLevel: null,
      enrolledGradeRank: 3,
      asOfMs: NOV,
    });
    expect(lines.join("\n")).not.toMatch(/Probability/);
    expect(mathSkillsLines({ areas: [], overallLevel: null, enrolledGradeRank: 3, asOfMs: NOV })).toEqual([]);
  });

  test("behind grade gives no distance; the overall hands the sentence to the teacher", () => {
    const lines = mathSkillsLines({
      areas: [area({ gradeValue: 2.1 }), area({ label: "Geometry", gradeValue: 2.3 })],
      overallLevel: 2.2,
      enrolledGradeRank: 3,
      asOfMs: NOV,
    });
    expect(lines[0]).toBe(
      'Across all math: a second-grade level (the family\'s Math page shows Grade 2.2). Give no distance from grade; write "[how this child\'s math compares with third-grade expectations]" for the teacher to fill in.',
    );
    expect(lines[1]).toMatch(/^Fractions: a second-grade level \(the Math page shows 2\.1\)\./);
    expect(lines.join("\n")).not.toMatch(/behind/);
    // Within the on-pace band the page's own words stand, behind included.
    const near = mathSkillsLines({ areas: [area({ gradeValue: 3.1 }), area({ gradeValue: 3.4 })], overallLevel: 3.4, enrolledGradeRank: 3, asOfMs: NOV });
    expect(near[0]).toMatch(/a third-grade level, on grade /);
    expect(near[1]).toMatch(/^Fractions: a third-grade level, 0\.3 years behind grade \(the Math page shows 3\.1\)\./);
  });

  test("kindergarten and no enrolled grade", () => {
    const lines = mathSkillsLines({ areas: [area({ gradeValue: 0.6 })], overallLevel: null, enrolledGradeRank: null, asOfMs: NOV });
    expect(lines[1]).toBe(
      "Fractions: a kindergarten level (the Math page shows K). 12 skills shown in daily practice and 4 credited from the placement check-in.",
    );
  });
});

// ── Reading and writing, through the rows the Skills tab builds ─────────

const TEACHER = "u_teacher" as Id<"users">;
const SCHOLAR = "u_scholar" as Id<"users">;

function stored(competency: string, over: Partial<Doc<"competencyScores">> = {}): Doc<"competencyScores"> {
  return {
    _id: `s_${competency}` as Id<"competencyScores">,
    _creationTime: 0,
    scholarId: SCHOLAR,
    framework: "humanities",
    competency,
    status: "level",
    level: 4.5,
    strengths: [{ point: "Orders events with clear time words.", quote: "First the lava cooled" }],
    weaknesses: [{ point: "Endings stop abruptly", quote: "The end." }],
    rationale: "Clear order across three pieces.",
    notElicited: [],
    pieces: [],
    pieceCount: 3,
    evidenceHash: "h",
    model: "m",
    frameworkVersion: 2,
    scoredAt: 1,
    isSuperseded: false,
    ...over,
  };
}

function rating(competency: string, value: Doc<"competencyRatings">["rating"], note?: string): Doc<"competencyRatings"> {
  return {
    _id: `r_${competency}` as Id<"competencyRatings">,
    _creationTime: 0,
    scholarId: SCHOLAR,
    framework: "humanities",
    competency,
    rating: value,
    ...(note ? { note } : {}),
    ratedBy: TEACHER,
    ratedAt: 1,
    isSuperseded: false,
  };
}

describe("reading and writing", () => {
  const traits = ["ideas", "organization", "voice", "word_choice"];
  const rows = buildCompetencyRows(
    HUMANITIES,
    [
      ...traits.map((k) => stored(k)),
      stored("conventions", { level: 3, override: { level: 5, byUserId: TEACHER, at: 1 } }),
      stored("reading_comprehension", { status: "no_data", level: undefined, noDataReason: "too_few_pieces", strengths: [], weaknesses: [], rationale: undefined, notElicited: ["questions about the main idea"] }),
    ],
    undefined,
    { stored: [rating("fluency_accuracy", "proficient", "Reads grade-level text with few slips."), rating("fluency_rate", "developing")] },
  );
  const lines = readingWritingSkillsLines(rows, 3.4);
  const line = (start: string) => lines.find((l) => l.startsWith(start));

  test("fluency: the rated parts in the rating's own words; unrated parts left out", () => {
    expect(lines[0]).toBe(
      "Reading fluency, rated by the teacher (Developing, In progress or Proficient): Accuracy: Proficient; Rate: Developing. Parts not listed are not rated yet; say nothing about them.",
    );
    expect(lines.join("\n")).not.toMatch(/Automaticity|Prosody/);
    expect(lines.join("\n")).not.toMatch(/note|few slips/i);
  });

  test("no data says no level yet, with what was never asked for as the teacher's context", () => {
    expect(line("Reading comprehension")).toBe(
      "Reading comprehension: no level yet. Say nothing about a level for it; you may describe the work itself. Teacher's context only, never for the parent: the work so far never asked for questions about the main idea.",
    );
  });

  test("half grades and the Skills tab's half-year distance; points without the child's quotes", () => {
    expect(line("Writing, ideas")).toBe(
      "Writing, ideas: grade 4½, 1 year ahead of grade. Why: Clear order across three pieces. Strengths: Orders events with clear time words. To grow next: Endings stop abruptly.",
    );
    expect(lines.join("\n")).not.toMatch(/First the lava cooled|The end\./);
  });

  test("a teacher's override wins, and the model's reason for its own level is left out", () => {
    expect(line("Writing, conventions")).toBe(
      "Writing, conventions: grade 5, 1½ years ahead of grade (set by the teacher). Strengths: Orders events with clear time words. To grow next: Endings stop abruptly.",
    );
  });

  test("the writing roll-up from its traits; unmeasured competencies left out", () => {
    // Five traits with levels (4.5 × 4, 5 by override): mean 4.6 → 4½.
    expect(line("Writing, all its parts together")).toBe("Writing, all its parts together: grade 4½, 1 year ahead of grade.");
    expect(line("Writing, sentence fluency")).toMatch(/: no level yet\./);
    expect(lines.join("\n")).not.toMatch(/Oral communication|Research/);
  });

  test("critical thinking flows through like Writing: its parts, and a roll-up once two have a level", () => {
    // Unscored here: the roll-up and each part say there is no level.
    expect(line("Critical thinking, all its parts together")).toBe(
      "Critical thinking, all its parts together: no level yet, because too few parts have one. Give no overall level for it.",
    );
    expect(line("Critical thinking, evaluation")).toMatch(/^Critical thinking, evaluation: no level yet\./);

    const scored = readingWritingSkillsLines(
      buildCompetencyRows(HUMANITIES, [
        stored("ct_analysis", { level: 4 }),
        stored("ct_inference", { level: 5 }),
        stored("ct_evaluation", {
          status: "no_data",
          level: undefined,
          noDataReason: "not_elicited",
          strengths: [],
          weaknesses: [],
          rationale: undefined,
          notElicited: ["judging a source"],
        }),
      ]),
      3.4,
    );
    const ct = scored.filter((l) => l.startsWith("Critical thinking"));
    expect(ct).toEqual([
      "Critical thinking, all its parts together: grade 4½, 1 year ahead of grade.",
      "Critical thinking, analysis: grade 4, ½ year ahead of grade. Why: Clear order across three pieces. Strengths: Orders events with clear time words. To grow next: Endings stop abruptly.",
      "Critical thinking, evaluation: no level yet. Say nothing about a level for it; you may describe the work itself. Teacher's context only, never for the parent: the work so far never asked for judging a source.",
      "Critical thinking, inference and reasoning: grade 5, 1½ years ahead of grade. Why: Clear order across three pieces. Strengths: Orders events with clear time words. To grow next: Endings stop abruptly.",
    ]);
  });

  test("behind grade gives no distance; no grade equivalent gives none", () => {
    const low = readingWritingSkillsLines(rows, 6.4);
    expect(low.find((l) => l.startsWith("Writing, ideas"))).toMatch(/^Writing, ideas: grade 4½\. Why:/);
    expect(readingWritingSkillsLines(rows, null).find((l) => l.startsWith("Writing, ideas"))).toMatch(/^Writing, ideas: grade 4½\. /);
  });

  test("which reports get reading and writing", () => {
    expect(isReadingWritingReport("Humanities")).toBe(true);
    expect(isReadingWritingReport("Language Arts")).toBe(true);
    expect(isReadingWritingReport("Writing Workshop")).toBe(true);
    expect(isReadingWritingReport("Math")).toBe(false);
    expect(isReadingWritingReport("Science")).toBe(false);
  });
});

describe("the prompt's Skills rules", () => {
  const prompt = buildParentReportSystemPrompt();

  test("levels come from the Skills block, word for word, never estimated", () => {
    expect(prompt).toMatch(/## Levels: the Skills block/);
    expect(prompt).toMatch(/use the Skills block's figures exactly as given, in its words/);
    expect(prompt).toMatch(/Never estimate a level from sessions, work, chat or your own impression/);
    expect(prompt).toMatch(/Where the block says no level yet, or just getting started, say nothing about a level for that area/);
    expect(prompt).toMatch(/A reading fluency rating is the teacher's own judgment\. Never contradict it/);
    expect(prompt).toMatch(/The levels are there to cite, not to recite/);
    // The retired math wording is gone.
    expect(prompt).not.toMatch(/as the evidence's summary states them|as reach|how far into the grade's skills/);
  });

  test("the request reminds the drafter only when a Skills block is there", () => {
    const e: ParentReportEvidence = {
      scholarFirstName: "Kai",
      pronouns: null,
      gradeLevel: "3",
      subject: "Humanities",
      isSel: false,
      periodLabel: "Fall",
      periodStart: "2026-08-15",
      periodEnd: "2026-12-15",
      familyGoals: [],
      pieces: [],
      groups: [{ key: "skills", label: "Skills", items: ["Writing: grade 4½."] }],
    };
    expect(buildParentReportUserPrompt(e)).toMatch(/Any level, grade or distance from grade comes from the Skills block/);
    expect(buildParentReportUserPrompt({ ...e, groups: [] })).not.toMatch(/Skills block/);
  });

  test("the page's half grades and distances pass the draft check", () => {
    expect(checkDraft("Kai writes at a grade 4½ level, 1 year ahead of grade, and is 1.2 years ahead of grade in fractions.")).toEqual([]);
  });
});

describe("quoted words", () => {
  test("every kind of quote is stripped; apostrophes are not quotes", () => {
    expect(withoutQuotes('Wrote "a big storm" today.')).toBe("Wrote … today.");
    expect(withoutQuotes("Wrote “a big storm” today.")).toBe("Wrote … today.");
    expect(withoutQuotes("Wrote ‘a big storm’ today.")).toBe("Wrote … today.");
    expect(withoutQuotes("Wrote \"one\" and “two” and ‘three’ and ‘it’s four’.")).toBe("Wrote … and … and … and ….");
    expect(withoutQuotes("Kai’s sentence doesn't stop; they don’t add detail.")).toBe("Kai’s sentence doesn't stop; they don’t add detail.");
  });
  test("a scorer's quotes of the child's work are left out of the reason and the points", () => {
    expect(withoutQuotes('Adds details such as "purple and bumpy" and a simile ("felt like sandpaper").')).toBe(
      "Adds details such as … and a simile (…).",
    );
    const row = readingWritingSkillsLines(
      buildCompetencyRows(HUMANITIES, [stored("ideas", { rationale: 'Uses "magma" well.', strengths: [{ point: 'Writes "the end" clearly', quote: "x" }] })]),
      3.4,
    ).find((l) => l.startsWith("Writing, ideas"));
    expect(row).toBe("Writing, ideas: grade 4½, 1 year ahead of grade. Why: Uses … well. Strengths: Writes … clearly. To grow next: Endings stop abruptly.");
  });
});
