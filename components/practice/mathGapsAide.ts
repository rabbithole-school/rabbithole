/**
 * "Design an activity with the aide" on the Math skills page: which skills a
 * scholar's request names for one domain, and how it reads. The Science page's
 * rule (components/science/scienceDisplay.ts → scholarGapBand), with skills in
 * place of expectations; designActivitySeed.ts words the request.
 */

import type { MasteryState } from "@/shared/treeMapLayout";
import { normalizeGradeTag } from "@/shared/grade";
import { gradeRank } from "@/shared/gradeRange";
import { gradeWords } from "@/components/practice/masteryGradeLevel";
import { scholarActivityAsk, seedList } from "@/components/aide/designActivitySeed";

/** A skill counts as shown once it's placed by a check-in, fluent or rock solid. */
const SHOWN: ReadonlySet<MasteryState> = new Set<MasteryState>(["placed", "fluent", "overlearned"]);

/** K = 0; null for no grade, pre-K, or a tag that isn't a grade. */
function gradeOf(grade: string | null | undefined): number | null {
  const rank = gradeRank(normalizeGradeTag(grade));
  return rank === null || rank < 0 ? null : rank;
}

/**
 * The skills a scholar's request names, for one domain: those at their grade
 * they haven't shown, or the next grade up with something left once they've
 * shown all of theirs. Without a grade on file, the lowest grade with
 * something left. Ungraded skills never count. null when every graded skill
 * from their grade up is shown.
 */
export function mathGapSkills<T extends { nodeKey: string; grade: string | null }>(
  gradeLevel: string | null | undefined,
  nodes: readonly T[],
  stateOf: (nodeKey: string) => MasteryState | undefined,
): { grade: number; gaps: T[] } | null {
  const own = gradeOf(gradeLevel);
  const byGrade = new Map<number, T[]>();
  for (const node of nodes) {
    const grade = gradeOf(node.grade);
    if (grade === null || (own !== null && grade < own)) continue;
    const state = stateOf(node.nodeKey);
    if (state !== undefined && SHOWN.has(state)) continue;
    byGrade.set(grade, [...(byGrade.get(grade) ?? []), node]);
  }
  if (byGrade.size === 0) return null;
  const grade = Math.min(...byGrade.keys());
  return { grade, gaps: byGrade.get(grade)! };
}

/**
 * What a scholar × domain panel puts in the staff aide's composer: the
 * domain's skills they haven't shown yet, and a request for an activity that
 * would let them show some. null with nothing to ask about.
 */
export function mathGapsAideSeed({
  scholarName,
  gradeLevel,
  domainLabel,
  grade,
  gaps,
}: {
  scholarName: string;
  gradeLevel: string | null | undefined;
  domainLabel: string;
  /** The grade the gaps come from (`mathGapSkills`). */
  grade: number;
  gaps: readonly { label: string }[];
}): string | null {
  if (gaps.length === 0) return null;
  const own = gradeOf(gradeLevel);
  const who = own === null ? scholarName : `${scholarName} (${gradeWords(own)})`;
  return [
    `${who} hasn't shown these ${gradeWords(grade)} ${domainLabel.toLowerCase()} skills yet:`,
    seedList(gaps.map((g) => ({ line: g.label, short: g.label }))),
    scholarActivityAsk("some of these"),
  ].join("\n");
}

/** The line under the button. */
export function mathGapsCaption(grade: number, count: number): string {
  return `For the ${count} ${gradeWords(grade)} ${count === 1 ? "skill" : "skills"} not shown yet.`;
}
