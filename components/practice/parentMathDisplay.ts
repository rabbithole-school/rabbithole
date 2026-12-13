/**
 * Display helpers for the parent Math page (`ParentMathPortrait.tsx`). Every number
 * here is computed by the server (convex/mathPortrait.ts → gatherMathPortrait);
 * these only decide whether and how to show it.
 */

import type { DomainPortrait, MathPortrait } from "@/convex/mathPortrait";
import type { GradeStandards } from "@/convex/lib/practice/standardsShown";
import { gradeEquivalentFromRank, schoolYearTenths } from "@/shared/gradeEquivalent";
import {
  hasSolidArea,
  isListedArea,
  isThinArea,
  parentLevelText,
  showOverallLevel,
  yearsFromGrade,
} from "@/shared/parentMathThin";

/** A school-day key as a short date, "Nov 1". The key is already the
 *  school's day, so it is formatted as a calendar date, never shifted by the
 *  viewer's zone. */
export function formatDayKeyShort(dayKey: string): string {
  const [year, month, day] = dayKey.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
}

/** "{Name}'s math · this term, since Sep 2", or just "{Name}'s math" with no
 *  term. `windowStartsDay` is the server's YYYY-MM-DD in the school's zone. */
export function mathContextLine(firstName: string, windowStartsDay: string | null | undefined): string {
  const head = `${firstName}'s math`;
  if (windowStartsDay == null) return head;
  return `${head} · this term, since ${formatDayKeyShort(windowStartsDay)}`;
}

/**
 * The count line under an area's recent skills: "12 skills demonstrated in
 * daily work · 4 credited by the placement check-in", either half alone when
 * the other is zero, or null when there is neither.
 */
export function areaSkillCountLine(dailySkills: number, placementSkills: number): string | null {
  const skills = (n: number) => `${n} ${n === 1 ? "skill" : "skills"}`;
  const daily = dailySkills > 0 ? `${skills(dailySkills)} demonstrated in daily work` : null;
  if (placementSkills === 0) return daily;
  const placement = `credited by the placement check-in`;
  return daily ? `${daily} · ${placementSkills} ${placement}` : `${skills(placementSkills)} ${placement}`;
}

/** "kindergarten", "1st grade", "3rd grade", "11th grade". */
export function gradeOrdinal(rank: number): string {
  if (rank === 0) return "kindergarten";
  const suffix = rank % 100 >= 11 && rank % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[rank % 10] ?? "th";
  return `${rank}${suffix} grade`;
}

export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** True when the child has shown the enrolled grade's standards at least as
 *  fast as the school year has run, or has shown them all. On schedule means
 *  the share shown is at least the share of the school year gone (the grade
 *  equivalent's month tenths: 40% by November). */
export function standardsOnSchedule(group: GradeStandards, asOfMs: number): boolean {
  return group.shown >= group.total || group.shown / group.total >= schoolYearTenths(new Date(asOfMs));
}

/** The Common Core line's words: "Already completed" / "On schedule to
 *  complete" / "Not yet on schedule to complete", then "grade 3 math
 *  standards (12/30 complete)". `onTrack` turns the status green. */
export function commonCoreStatusText(
  group: GradeStandards,
  asOfMs: number,
): { status: string; sentence: string; onTrack: boolean } {
  const grade = group.grade === "K" ? "kindergarten" : `grade ${group.grade}`;
  const complete = group.shown >= group.total;
  const onTrack = standardsOnSchedule(group, asOfMs);
  const status = complete ? "Already completed" : onTrack ? "On schedule to complete" : "Not yet on schedule to complete";
  return { status, sentence: `${grade} math standards (${group.shown}/${group.total} complete)`, onTrack };
}

/** What the parent Math page leads with, decided once so the page and the
 *  Home summary card agree. */
export interface ParentMathSummary {
  /** Areas with any credited skill: the table's rows. */
  areas: DomainPortrait[];
  /** At least one area is not thin; without one the page says "Not enough math yet". */
  solid: boolean;
  /** The "Across all math" level, printed only with two or more solid areas. */
  overallLevel: number | null;
  gradeEquivalent: number | null;
  /** The enrolled grade's Common Core standards, when the portrait has them. */
  enrolledStandards: GradeStandards | undefined;
  /** Whether the Common Core line shows. With one solid area the count rests
   *  on thin data, so only an on-schedule line shows: "Not yet on schedule"
   *  would read as a verdict on a child who has barely practised. */
  commonCoreShown: boolean;
  /** The headline level: across all math, else the one solid area's when
   *  exactly one is solid; otherwise null, so no area is ever picked out.
   *  `label` names the area, null for the overall level. */
  headline: {
    label: string | null;
    level: number;
    levelText: string;
    distance: { text: string; ahead: boolean } | null;
  } | null;
}

export function parentMathSummary(portrait: MathPortrait): ParentMathSummary {
  const areas = portrait.domains.filter(isListedArea);
  const overall = portrait.overall;
  const solid = areas.length > 0 && hasSolidArea(areas);
  const overallLevel = solid && showOverallLevel(areas) ? (overall?.level?.value ?? null) : null;
  const gradeEquivalent = gradeEquivalentFromRank(overall?.enrolledGradeRank ?? null, new Date(portrait.asOfMs));
  const enrolledStandards =
    overall?.enrolledGradeRank != null
      ? overall.standards?.find((g) => g.gradeRank === overall.enrolledGradeRank)
      : undefined;
  const commonCoreShown =
    solid &&
    enrolledStandards !== undefined &&
    (overallLevel !== null || standardsOnSchedule(enrolledStandards, portrait.asOfMs));
  const distance = (level: number) => (gradeEquivalent !== null ? yearsFromGrade(level, gradeEquivalent) : null);
  let headline: ParentMathSummary["headline"] = null;
  if (overallLevel !== null) {
    headline = { label: null, level: overallLevel, levelText: parentLevelText(overallLevel, "tile"), distance: distance(overallLevel) };
  } else {
    // Never a choice among areas: only when exactly one area is solid, its
    // level is the only one printed, so it leads. With several solid areas
    // and no overall level, there is no headline.
    const solidAreas = areas.filter((a) => !isThinArea(a));
    const area = solidAreas.length === 1 ? solidAreas[0] : undefined;
    if (area && area.gradeValue !== null) {
      headline = {
        label: area.label,
        level: area.gradeValue,
        levelText: parentLevelText(area.gradeValue, "table"),
        distance: distance(area.gradeValue),
      };
    }
  }
  return { areas, solid, overallLevel, gradeEquivalent, enrolledStandards, commonCoreShown, headline };
}

/**
 * What a Home summary card says: a large plain headline (with an optional
 * small gray note after it), a line beside a dot, and a gray line at the
 * bottom. On these cards green means one thing, at or above grade level:
 * `dot.atOrAboveGrade` turns the dot green, and nothing else is colored.
 */
export interface HomeCardText {
  headline: string;
  headlineNote: string | null;
  dot: { text: string; atOrAboveGrade: boolean } | null;
  sub: string | null;
}

/** "Grade 4.1" or "Kindergarten" for the headline. */
function headlineLevel(level: number): string {
  return parentLevelText(level, "tile");
}

/** The Common Core line as plain text: "On schedule for 2nd grade standards · 11 of 16 shown". */
export function commonCorePlainLine(group: GradeStandards, asOfMs: number): string {
  const grade = gradeOrdinal(group.gradeRank);
  const shown = `${group.shown} of ${group.total} shown`;
  if (group.shown >= group.total) return `Already completed ${grade} standards · ${shown}`;
  if (standardsOnSchedule(group, asOfMs)) return `On schedule for ${grade} standards · ${shown}`;
  return `Not yet on schedule for ${grade} standards · ${shown}`;
}

/**
 * The Home Math card, from the same summary the Math page draws
 * (`parentMathSummary`): the headline level, its distance from this month's
 * grade expectations beside the dot, and the Common Core line when the page
 * shows one.
 */
export function mathHomeCard(portrait: MathPortrait): HomeCardText {
  const summary = parentMathSummary(portrait);
  const rank = portrait.overall?.enrolledGradeRank ?? null;
  const sub =
    summary.commonCoreShown && summary.enrolledStandards
      ? commonCorePlainLine(summary.enrolledStandards, portrait.asOfMs)
      : null;
  const { headline } = summary;
  if (headline === null) {
    return {
      headline: summary.solid ? "Levels by area are on the Math page" : "Not enough math yet",
      headlineNote: null,
      dot: null,
      sub: summary.solid ? sub : null,
    };
  }
  let dot: HomeCardText["dot"] = null;
  if (headline.distance && rank !== null) {
    const grade = gradeOrdinal(rank);
    const month = MONTH_NAMES[new Date(portrait.asOfMs).getMonth()];
    const onGrade = headline.distance.text === "On grade";
    dot = {
      text: onGrade
        ? `On grade for ${grade} in ${month}`
        : `${headline.distance.text}${headline.distance.ahead ? " of" : ""} ${grade} in ${month}`,
      atOrAboveGrade: onGrade || headline.distance.ahead,
    };
  }
  const note = headline.label === null ? null : headline.label.charAt(0).toLowerCase() + headline.label.slice(1);
  return { headline: headlineLevel(headline.level), headlineNote: note, dot, sub };
}
