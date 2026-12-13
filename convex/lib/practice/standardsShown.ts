/**
 * Which Common Core math standards a scholar has shown, per math area and
 * grade, from the practice graph's standard tags (`knowledgeNodes.
 * standardCodes`, framework "CCSS") and the scholar's mastery rows.
 *
 * A standard counts as SHOWN when every graded skill in the catalog tagged
 * with it is credited, by the same credit rule as the math level
 * (`mathLevel` in frontierGrade.ts): access proven, from daily work
 * (`isFluent`, the demonstrated gate) or from the placement check-in (the
 * inferred sources). `shownBy` keeps that distinction: "daily_work" when every
 * one of its skills was shown in daily practice, "check_in" when any rests on
 * placement credit. A standard tagged on skills in more than one area is
 * judged on all of them, and listed in each area that has one.
 *
 * Grouped by the standard's own grade (its code's prefix: "3.NF.A.1" is grade
 * 3), falling back to the skills' grade for codes without one (high-school
 * codes such as "A-CED.A.1").
 *
 * Read through `gatherMathPortrait(..., { withStandards: true })`: the parent
 * Math page (parents.childMathPortrait) and the in-app parent aide
 * (lib/scholarReadTools.ts).
 */

import type { DatabaseReader } from "../../_generated/server";
import { accessProven, isFluent } from "./scheduler";
import type { MasteryRowForGrade } from "./frontierGrade";
import { gradeLabelFromRank, gradeRank } from "../../../shared/gradeRange";

export interface StandardShown {
  /** The code as the standards table writes it, cluster letter dropped:
   *  "3.NF.3d" (tagged "3.NF.A.3d"). */
  code: string;
  /** Its plain-language name from the `standards` table, or null when the
   *  table has no row for the code. */
  name: string | null;
  shown: boolean;
  /** One sample problem from a skill tagged with the standard, when one can be shown as text. */
  example?: string;
  /** How it was shown, or null when it wasn't. */
  shownBy: "daily_work" | "check_in" | null;
}

export interface GradeStandards {
  gradeRank: number;
  /** "K", "3". */
  grade: string;
  shown: number;
  shownInDailyWork: number;
  total: number;
  standards: StandardShown[];
}

export interface StandardsNode {
  nodeKey: string;
  label?: string;
  grade?: string | null;
  standardCodes?: { framework: string; code: string }[];
}

/**
 * A CCSS code as the standards table writes it: the cluster letter dropped
 * ("K.CC.A.1" → "K.CC.1", "3.NF.A.3d" → "3.NF.3d", "A-CED.A.1" → "A-CED.1").
 * A grade code's second segment is its domain ("3.G.A.2": "G" stays), so only
 * a single capital from the third segment on is a cluster; a high-school code
 * ("A-CED") has its cluster second.
 */
export function standardCode(raw: string): string {
  const parts = raw.trim().split(".");
  const firstClusterIndex = parts[0]?.includes("-") ? 1 : 2;
  return parts
    .filter((seg, i) => !(i >= firstClusterIndex && i < parts.length - 1 && /^[A-Z]$/.test(seg)))
    .join(".");
}

/** The grade a code names ("3.NF.1" → 3, "K.CC.1" → 0), or null. */
function codeGradeRank(code: string): number | null {
  const prefix = code.split(".")[0];
  return /^(K|\d+)$/.test(prefix) ? gradeRank(prefix) : null;
}

type Credit = "daily" | "placement";

export interface StandardFacts {
  code: string;
  rank: number;
  domains: Set<string>;
  credits: (Credit | null)[];
  /** The skills tagged with it, in catalog order. */
  nodeKeys: string[];
}

/** Each credited skill's credit: shown in daily work, or placement credit. */
function creditBySkill(rows: readonly MasteryRowForGrade[]): Map<string, Credit> {
  const credit = new Map<string, Credit>();
  for (const row of rows) {
    if (credit.has(row.skillKey) || !accessProven(row)) continue;
    credit.set(row.skillKey, isFluent(row) ? "daily" : "placement");
  }
  return credit;
}

/**
 * Every CCSS standard tagged on a graded catalog skill, with each of its
 * skills' credit. `nodesByDomain` is the whole math catalog (loadMathCatalog).
 */
export function collectStandards(
  nodesByDomain: ReadonlyMap<string, readonly StandardsNode[]>,
  rows: readonly MasteryRowForGrade[],
): Map<string, StandardFacts> {
  const credit = creditBySkill(rows);
  const byCode = new Map<string, StandardFacts>();
  for (const [domain, nodes] of nodesByDomain) {
    for (const node of nodes) {
      const nodeRank = gradeRank(node.grade);
      if (nodeRank === null || nodeRank < 0) continue;
      const codes = new Set(
        (node.standardCodes ?? [])
          .filter((c) => c.framework === "CCSS" && c.code.trim() !== "")
          .map((c) => standardCode(c.code)),
      );
      for (const code of codes) {
        const facts = byCode.get(code) ?? {
          code,
          rank: codeGradeRank(code) ?? nodeRank,
          domains: new Set<string>(),
          credits: [],
          nodeKeys: [],
        };
        if (codeGradeRank(code) === null) facts.rank = Math.min(facts.rank, nodeRank);
        facts.domains.add(domain);
        facts.credits.push(credit.get(node.nodeKey) ?? null);
        facts.nodeKeys.push(node.nodeKey);
        byCode.set(code, facts);
      }
    }
  }
  return byCode;
}

/** A skill the scholar has shown that no Common Core standard is tagged on. */
export interface SkillBeyondStandards {
  nodeKey: string;
  label: string;
  gradeRank: number;
  shownBy: "daily_work" | "check_in";
  /** One sample problem for the skill, as text, when one can be shown without a picture. */
  example?: string;
}

export interface AreaSkillsBeyondStandards {
  domain: string;
  skills: SkillBeyondStandards[];
}

/**
 * The graded skills a scholar is credited with that carry no Common Core tag:
 * Rabbithole's curriculum goes past the standards (discrete math is nearly all
 * of this kind). Per area, in curriculum order, easiest grade first. Credit is
 * the standards rule's own: practice shown in daily work, or placement credit
 * from the check-in.
 */
export function skillsBeyondStandards(
  nodesByDomain: ReadonlyMap<string, readonly StandardsNode[]>,
  rows: readonly MasteryRowForGrade[],
): AreaSkillsBeyondStandards[] {
  const credit = creditBySkill(rows);
  const out: AreaSkillsBeyondStandards[] = [];
  for (const [domain, nodes] of nodesByDomain) {
    const skills: SkillBeyondStandards[] = [];
    for (const node of nodes) {
      const rank = gradeRank(node.grade);
      if (rank === null || rank < 0 || !node.label) continue;
      if ((node.standardCodes ?? []).some((c) => c.framework === "CCSS" && c.code.trim() !== "")) continue;
      const by = credit.get(node.nodeKey);
      if (!by) continue;
      skills.push({ nodeKey: node.nodeKey, label: node.label, gradeRank: rank, shownBy: by === "daily" ? "daily_work" : "check_in" });
    }
    if (skills.length > 0) out.push({ domain, skills: skills.sort((a, b) => a.gradeRank - b.gradeRank) });
  }
  return out;
}

function judged(facts: StandardFacts): Omit<StandardShown, "name"> {
  const shown = facts.credits.length > 0 && facts.credits.every((c) => c !== null);
  return {
    code: facts.code,
    shown,
    shownBy: !shown ? null : facts.credits.every((c) => c === "daily") ? "daily_work" : "check_in",
  };
}

/**
 * The grades to show for an area with this level: every grade the area has
 * standards in, from its first up to the grade it is working in (the level's
 * whole part: 3.4 is in grade 3), newest first, so a family sees earlier
 * grades filled in too. When the grade it is working in has none (the area's
 * catalog ends below it), the highest grade that has some stands in for it.
 * An area whose standards all sit above the grade it is working in shows none:
 * a grade ahead of the child is no measure of where they are.
 */
export function gradesToShow(level: number, available: readonly number[]): number[] {
  const working = Math.floor(level);
  return [...new Set(available)].filter((r) => r <= working).sort((a, b) => b - a);
}

/**
 * The Common Core standards for all of math, one group per grade, names not
 * yet attached: every standard any area's skills are tagged with, pooled, so a
 * grade's row is the grade's math rather than one area's slice of it (a
 * single area's grade 2 row held one standard and read as the whole grade).
 * `level` picks the grades (`gradesToShow`).
 */
export function mathStandards(
  level: number,
  byCode: ReadonlyMap<string, StandardFacts>,
): Array<Omit<GradeStandards, "standards"> & { standards: Omit<StandardShown, "name">[] }> {
  const inArea = [...byCode.values()];
  const grades = gradesToShow(level, inArea.map((f) => f.rank));
  return grades.map((rank) => {
    const standards = inArea
      .filter((f) => f.rank === rank)
      .map(judged)
      .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
    return {
      gradeRank: rank,
      grade: gradeLabelFromRank(rank),
      shown: standards.filter((s) => s.shown).length,
      shownInDailyWork: standards.filter((s) => s.shownBy === "daily_work").length,
      total: standards.length,
      standards,
    };
  });
}

/** The imported descriptions keep HTML entities ("&gt;" for ">"). */
function decodeEntities(text: string): string {
  return text
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * Plain-language names for codes from the `standards` table (math rows): the
 * row's `understanding` when it has one, else its description. A code with a
 * sub-letter ("3.NF.3d") falls back to its parent's row ("3.NF.3").
 */
export async function standardNames(
  db: DatabaseReader,
  codes: Iterable<string>,
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const lookup = async (notation: string) => {
    const rows = await db
      .query("standards")
      .withIndex("by_notation", (q) => q.eq("notation", notation))
      .collect();
    const row = rows.find((r) => r.subject === "Mathematics");
    const text = row ? decodeEntities(row.understanding ?? row.description).trim() : "";
    return text || null;
  };
  for (const code of new Set(codes)) {
    const name = (await lookup(code)) ?? (/[a-z]$/.test(code) ? await lookup(code.replace(/[a-z]+$/, "")) : null);
    if (name) names.set(code, name);
  }
  return names;
}
