/**
 * The Skills block of a parent report's evidence: where the child stands, in
 * the words the family's Math page and the teacher's Skills tab use, so the
 * prose report agrees with the pages a parent reads beside it.
 *
 * Pure. Every number comes from the read model those screens use: the math
 * portrait (`gatherMathPortrait`) and the competency rows
 * (`buildCompetencyRows`, which applies a teacher's override and the writing
 * roll-up). Nothing here computes a level; it only decides whether a level may
 * be stated and words it:
 * - Math follows the parent page's thin rule (shared/parentMathThin.ts): an
 *   area resting on too few skills states no level, and the overall level is
 *   given only when the page prints one. The distance from the grade
 *   equivalent is the page's own phrase ("1.2 years ahead").
 * - Reading and writing give half grades and the Skills tab's distance in
 *   half years; an area with no level says so, and a competency the product
 *   doesn't measure yet is left out, as the parent page leaves it out.
 * - Reading fluency gives only the parts a teacher has rated, in the rating's
 *   own word.
 * A distance in the "behind" band is never stated: the record can't yet tell a
 * real gap from a skill map still being filled in, so that sentence is the
 * teacher's (the policy the overall math line has always had).
 */

import { subjectDisciplines } from "./classResolver";
import { gradeAdjective, withArticle, wholeGradeLevel, areaSourcesClause, areaTermClause } from "./parentReport";
import { isListedArea, isThinArea, parentLevelText, showOverallLevel, yearsFromGrade } from "../../shared/parentMathThin";
import { gradeEquivalentFromRank, gradeRelativeBand, levelDelta } from "../../shared/gradeEquivalent";
import { halfGradeText, halfYearsFromGrade } from "../../shared/competencyLevels";
import { competencyRatingLabel } from "../../shared/competencyFrameworks";
import type { CompetencyRow } from "../competencyScores";

/** Longest Skills line: a writing trait carries its reason and its points. */
export const MAX_SKILLS_LINE_CHARS = 900;
/** A scorer's reason, clipped: the drafter needs the gist, not the essay. */
const MAX_RATIONALE_CHARS = 280;
/** Strength and next-step points per competency. */
const MAX_POINTS = 3;

export const MATH_SKILLS_LABEL =
  "Skills: where the child stands in math now, worded as the family's Math page shows it. Any level, grade or distance from grade in the report comes from these lines, in these words";
export const READING_WRITING_SKILLS_LABEL =
  "Skills: reading and writing levels and the teacher's reading fluency ratings, as the teacher's Skills tab shows them. Any level, grade or distance from grade in the report comes from these lines, in these words";

/** A report about reading or writing: its class is language arts or humanities. */
export function isReadingWritingReport(subject: string): boolean {
  return subjectDisciplines(subject).some((d) => d === "language arts" || d === "humanities");
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Whether a distance may be stated: anything but the "behind" band. */
function statesDistance(level: number, gradeEquivalent: number): boolean {
  return gradeRelativeBand(levelDelta(level, gradeEquivalent)) !== "behind";
}

/** "1.2 years ahead of grade", "0.3 years behind grade", "on grade"; from the page's own phrase. */
function ofGrade(text: string): string {
  if (text === "On grade") return "on grade";
  return text.endsWith("ahead") ? `${text} of grade` : `${text} grade`;
}

// ── Math ────────────────────────────────────────────────────────────────

/** One math area as the portrait gives it, plus the report term's split. */
export interface SkillsMathArea {
  label: string;
  /** The portrait's level (`DomainPortrait.gradeValue`). */
  gradeValue: number | null;
  fluentSkills: number;
  placementSkills: number;
  /** Skills that turned fluent in the report's term, new to the child and
   *  already known; absent when the term's split isn't read. */
  term?: { learned: number; known: number };
}

export interface SkillsMathInput {
  areas: readonly SkillsMathArea[];
  /** The portrait's overall level value (`overall.level.value`), or null. */
  overallLevel: number | null;
  enrolledGradeRank: number | null;
  /** The portrait's moment: the grade equivalent is read at it, as the page does. */
  asOfMs: number;
}

/** The math Skills lines: the overall level first, then each listed area in the order given. */
export function mathSkillsLines(input: SkillsMathInput): string[] {
  const areas = input.areas.filter(isListedArea);
  if (areas.length === 0) return [];
  const ge = gradeEquivalentFromRank(input.enrolledGradeRank, new Date(input.asOfMs));
  const lines: string[] = [];
  const overall = showOverallLevel(areas) ? input.overallLevel : null;
  if (overall === null) {
    lines.push(
      "Across all math: no overall level yet. The family's Math page shows none until at least two areas have enough skills, so give no overall level.",
    );
  } else {
    const level = withArticle(wholeGradeLevel(overall));
    const page = `the family's Math page shows ${parentLevelText(overall, "tile")}`;
    if (ge === null) lines.push(`Across all math: ${level} (${page}).`);
    else if (statesDistance(overall, ge)) lines.push(`Across all math: ${level}, ${ofGrade(yearsFromGrade(overall, ge).text)} (${page}).`);
    else
      lines.push(
        `Across all math: ${level} (${page}). Give no distance from grade; write "[how this child's math compares with ${gradeAdjective(input.enrolledGradeRank!)} expectations]" for the teacher to fill in.`,
      );
  }
  for (const a of areas) {
    const parts: string[] = [];
    if (isThinArea(a) || a.gradeValue === null) {
      parts.push(`${a.label}: just getting started. The Math page shows no level for this area, so give none.`);
    } else {
      const level = withArticle(wholeGradeLevel(a.gradeValue));
      const page = `the Math page shows ${parentLevelText(a.gradeValue, "table")}`;
      parts.push(
        ge !== null && statesDistance(a.gradeValue, ge)
          ? `${a.label}: ${level}, ${ofGrade(yearsFromGrade(a.gradeValue, ge).text)} (${page}).`
          : `${a.label}: ${level} (${page}).`,
      );
    }
    const sources = areaSourcesClause(a.fluentSkills, a.placementSkills);
    if (sources) parts.push(sources);
    if (a.fluentSkills === 0) parts.push("No skills shown in daily practice in this area yet.");
    else if (a.term) parts.push(areaTermClause(a.term.learned, a.term.known));
    lines.push(parts.join(" "));
  }
  return lines;
}

// ── Reading and writing ─────────────────────────────────────────────────

/**
 * The fields of a `CompetencyRow` the block reads. Picked from the row type
 * itself, so the two can't drift apart (the override is the stored object,
 * which is `undefined` as well as `null` when absent).
 */
export type SkillsCompetencyRow = Pick<
  CompetencyRow,
  | "competency"
  | "label"
  | "parent"
  | "evidence"
  | "isRollup"
  | "status"
  | "level"
  | "override"
  | "strengths"
  | "weaknesses"
  | "rationale"
  | "notElicited"
  | "rating"
  | "rated"
>;

/** "kindergarten", "4½": the Skills tab's half grade inside a sentence. */
function halfGradeWords(level: number): string {
  const text = halfGradeText(level);
  return text === "K" ? "kindergarten" : `grade ${text}`;
}

/** Text with any quoted words replaced by an ellipsis: the scorer quotes the child's work,
 *  and the report quotes a child only from the verified reading notes. */
export function withoutQuotes(text: string): string {
  return text
    .replace(/["“”][^"“”\n]*["“”]/g, "…")
    // Curly single quotes as quotation marks; a closing ’ inside a word (it’s, Kai’s) doesn't end the span.
    .replace(/‘[^‘\n]*?’(?![\p{L}\p{N}])/gu, "…")
    .replace(/\s+/g, " ")
    .trim();
}

/** Points without the child's quoted lines: what the scorer saw, in its words. */
function points(list: readonly { point: string }[]): string {
  return list
    .slice(0, MAX_POINTS)
    .map((p) => withoutQuotes(p.point).replace(/[.;]+$/, ""))
    .filter(Boolean)
    .join("; ");
}

function notAskedClause(row: SkillsCompetencyRow): string | null {
  if (row.notElicited.length === 0) return null;
  return `Teacher's context only, never for the parent: the work so far never asked for ${row.notElicited.join("; ")}.`;
}

/**
 * The reading and writing Skills lines, in framework order, from the rows the
 * teacher's Skills tab reads (`buildCompetencyRows`). `gradeEquivalent` is the
 * enrolled grade's, read now, as the Skills tab reads it; null states no distance.
 */
export function readingWritingSkillsLines(
  rows: readonly SkillsCompetencyRow[],
  gradeEquivalent: number | null,
): string[] {
  const labelOf = new Map(rows.map((r) => [r.competency, r.label]));
  const lines: string[] = [];
  for (const row of rows) {
    if (row.evidence === "none_yet") continue;
    if (row.evidence === "teacher") {
      // A teacher-rated area: its rated parts, under the area's name; an
      // area with none rated is left out, as on the parent page.
      if (row.parent !== null) continue;
      const parts = rows.filter((r) => r.parent === row.competency && r.rating !== null);
      if (parts.length === 0) continue;
      // The rating word only: the teacher's free-text note is never shown to parents.
      const rated = parts.map((p) => `${p.label}: ${competencyRatingLabel(p.rating!)}`);
      lines.push(
        `${row.label}, rated by the teacher (Developing, In progress or Proficient): ${rated.join("; ")}. Parts not listed are not rated yet; say nothing about them.`,
      );
      continue;
    }
    const name = row.isRollup
      ? `${row.label}, all its parts together`
      : row.parent !== null
        ? `${labelOf.get(row.parent) ?? row.parent}, ${row.label.charAt(0).toLowerCase()}${row.label.slice(1)}`
        : row.label;
    const parts: string[] = [];
    if (row.status === "level" && row.level !== null) {
      const distance =
        gradeEquivalent !== null && statesDistance(row.level, gradeEquivalent)
          ? `, ${ofGrade(halfYearsFromGrade(row.level, gradeEquivalent).text)}`
          : "";
      parts.push(`${name}: ${halfGradeWords(row.level)}${distance}${row.override ? " (set by the teacher)" : ""}.`);
      if (!row.isRollup) {
        if (row.rationale && !row.override) parts.push(`Why: ${clip(withoutQuotes(row.rationale), MAX_RATIONALE_CHARS)}`);
        const strengths = points(row.strengths);
        if (strengths) parts.push(`Strengths: ${strengths}.`);
        const next = points(row.weaknesses);
        if (next) parts.push(`To grow next: ${next}.`);
      }
    } else {
      parts.push(
        row.isRollup
          ? `${name}: no level yet, because too few parts have one. Give no overall level for it.`
          : `${name}: no level yet. Say nothing about a level for it; you may describe the work itself.`,
      );
    }
    const notAsked = notAskedClause(row);
    if (notAsked) parts.push(notAsked);
    lines.push(parts.join(" "));
  }
  return lines;
}
