/**
 * The SEL rubric a teacher rates each scholar on for the end-of-term SEL
 * report: six areas, each scored 1–10 in five levels of two numbers. The lower
 * number of a level is a skill newly at it; the higher one is the same
 * level shown consistently and independently. The wording is the school's own
 * rubric (December 2026), kept verbatim so a teacher rates
 * against the words they were given.
 *
 * Why a teacher rates by hand: an Opus spike over a term of the record
 * (Dec 2026) could place children on learning dispositions and little else.
 * Social awareness, relationships and self-regulation happen off screen, and
 * conversations with Rabbithole are deliberately not evidence of how a child
 * treats people. So the teacher gives the number, and the drafter turns the
 * rubric's words for that level into prose (convex/parentReports.ts →
 * selRatingLines). Parents read only the prose; no number reaches them.
 */

export type SelLevel = {
  name: string;
  low: number;
  high: number;
  /** The rubric's general description of the level. */
  summary: string;
};

export const SEL_LEVELS: readonly SelLevel[] = [
  { name: "Beginning", low: 1, high: 2, summary: "Skill is emerging; student frequently needs adult support, modeling, or reminders." },
  { name: "Developing", low: 3, high: 4, summary: "Student demonstrates the skill inconsistently and benefits from prompting and guidance." },
  { name: "Demonstrating", low: 5, high: 6, summary: "Student generally demonstrates the skill in familiar situations, with occasional support." },
  { name: "Proficient", low: 7, high: 8, summary: "Student demonstrates the skill consistently and independently across varied situations." },
  {
    name: "Advanced",
    low: 9,
    high: 10,
    summary:
      "Student demonstrates sophisticated understanding, self-direction, and the ability to apply or extend the skill in challenging situations.",
  },
];

export type SelArea = {
  key: string;
  /** Sentence case, as the page shows it. */
  label: string;
  summary: string;
  /** What each level looks like in this area, in SEL_LEVELS order. */
  exemplars: readonly [string, string, string, string, string];
};

export const SEL_AREAS: readonly SelArea[] = [
  {
    key: "self_awareness",
    label: "Self-awareness",
    summary: "Recognizing emotions, personal strengths, challenges, interests, and learning needs.",
    exemplars: [
      "Has difficulty identifying or describing feelings, strengths, or challenges. Often needs help recognizing how personal reactions affect learning or interactions.",
      "Can identify some emotions and personal preferences but may have difficulty explaining reactions or recognizing strengths and challenges without prompting.",
      "Generally recognizes and communicates feelings, strengths, and areas for growth. Can identify when something is difficult or when help is needed.",
      "Demonstrates thoughtful understanding of personal strengths, challenges, emotions, and learning preferences. Can explain how these influence behavior and learning.",
      "Demonstrates nuanced self-understanding. Reflects on personal patterns, recognizes changing needs, and independently uses self-knowledge to guide growth and choices.",
    ],
  },
  {
    key: "self_management",
    label: "Self-management",
    summary: "Managing emotions, attention, behavior, time, and responses to frustration.",
    exemplars: [
      "Frequently needs adult assistance to regulate emotions, sustain attention, manage transitions, or respond to frustration.",
      "Uses some regulation strategies but applies them inconsistently. Often needs reminders or support to return to a task or manage reactions.",
      "Usually manages emotions, attention, and behavior in familiar situations. Can use strategies to work through frustration and complete tasks.",
      "Independently manages attention, emotions, time, and behavior across varied situations. Adjusts strategies when circumstances change.",
      "Demonstrates strong self-regulation under challenging conditions. Anticipates difficulties, selects effective strategies, and adapts independently when initial approaches do not work.",
    ],
  },
  {
    key: "social_awareness",
    label: "Social awareness",
    summary: "Recognizing and respecting others’ perspectives, feelings, differences, and experiences.",
    exemplars: [
      "Often has difficulty recognizing how others may feel or see a situation. Needs substantial guidance to consider perspectives different from their own.",
      "Recognizes some feelings and perspectives of others but may need prompting to consider different viewpoints or respond with sensitivity.",
      "Generally recognizes others’ feelings and perspectives. Shows respect for differences and can consider viewpoints beyond their own.",
      "Consistently demonstrates empathy and perspective-taking. Recognizes differing needs, experiences, and viewpoints, including in complex social situations.",
      "Demonstrates sophisticated perspective-taking. Thoughtfully considers multiple viewpoints and responds with sensitivity to complex interpersonal and cultural situations.",
    ],
  },
  {
    key: "relationship_skills",
    label: "Relationship skills",
    summary: "Communicating, listening, cooperating, resolving disagreements, and contributing constructively to a group.",
    exemplars: [
      "Needs frequent support to communicate needs, listen to others, cooperate, or navigate disagreements.",
      "Participates in interactions and group work but may struggle with listening, sharing responsibility, or resolving disagreements independently.",
      "Generally communicates respectfully, listens, contributes to group work, and works through routine disagreements with occasional support.",
      "Communicates effectively, collaborates reliably, handles disagreements constructively, and contributes positively to group outcomes.",
      "Navigates complex collaborations and disagreements thoughtfully. Helps groups communicate, solve problems, and reach productive outcomes without dominating others.",
    ],
  },
  {
    key: "responsible_decision_making",
    label: "Responsible decision-making",
    summary: "Considering consequences, exercising sound judgment, taking responsibility, and making thoughtful and ethical choices.",
    exemplars: [
      "Often makes choices without considering consequences. Needs substantial adult guidance to recognize responsibility or repair the effects of actions.",
      "Can recognize some consequences and appropriate choices but may act impulsively or need reminders to consider others and take responsibility.",
      "Generally considers consequences, follows through on responsibilities, and recognizes when choices have affected others.",
      "Makes thoughtful and responsible choices independently. Considers fairness, consequences, and the needs of others, and takes ownership of mistakes.",
      "Demonstrates mature judgment in complex situations. Weighs competing considerations, anticipates consequences, and acts with integrity even when choices are difficult.",
    ],
  },
  {
    key: "learning_dispositions_agency",
    label: "Learning dispositions and agency",
    summary:
      "Demonstrating curiosity, initiative, adaptability, intellectual risk-taking, resilience, and ownership of learning.",
    exemplars: [
      "Relies heavily on adult direction to begin or sustain work. May avoid unfamiliar challenges or give up when initial efforts are unsuccessful.",
      "Shows interest and initiative in preferred activities but may need encouragement to persist, take risks, or engage with challenging tasks.",
      "Demonstrates curiosity, participates actively, and generally persists through challenges. Takes some ownership of learning and responds to feedback.",
      "Independently pursues interests, embraces appropriate challenges, adapts when plans change, and uses feedback to improve work.",
      "Demonstrates exceptional ownership and intellectual initiative. Independently identifies opportunities, pursues questions deeply, adapts creatively to setbacks, and takes responsibility for meaningful learning goals.",
    ],
  },
];

/** One line the rating card shows above the areas: the rubric's guidelines, condensed. */
export const SEL_RATING_GUIDE =
  "Rate what you've seen over the whole term. Use the higher number in a level when the child does it consistently and on their own. Don't take quietness, introversion or a liking for working alone as weak social skills.";

/** A teacher's answer for one area: a score from 1 to 10, or "not_seen". */
export type SelAreaRating = number | "not_seen";

/** One stored entry on a report row (courseNarratives.selRatings). */
export type SelRatingEntry = { area: string; rating?: SelAreaRating; moment?: string };

/** The longest moment a teacher can type for one area. */
export const MAX_SEL_MOMENT_CHARS = 300;

export function selArea(key: string): SelArea | undefined {
  return SEL_AREAS.find((a) => a.key === key);
}

export function isSelScore(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 10;
}

/** Whether any area has a 1–10 score ("Draft all" waits for one on the SEL report). */
export function hasSelScore(entries: readonly SelRatingEntry[] | undefined): boolean {
  return (entries ?? []).some((e) => isSelScore(e.rating));
}

/** The level a score sits in, and whether it is the level's lower number. */
export function selLevelOf(score: number): { level: SelLevel; index: number; early: boolean } {
  const index = Math.min(SEL_LEVELS.length - 1, Math.max(0, Math.ceil(score / 2) - 1));
  return { level: SEL_LEVELS[index], index, early: score % 2 === 1 };
}

/**
 * The entries a report row should store after one area changes. `rating`
 * undefined leaves the area's rating alone and null clears it; `moment`
 * undefined leaves it alone and an empty string clears it. An area left with
 * neither a rating nor a moment is dropped. Order follows SEL_AREAS.
 */
export function withSelRating(
  current: readonly SelRatingEntry[],
  area: string,
  change: { rating?: SelAreaRating | null; moment?: string },
): SelRatingEntry[] {
  const prev = current.find((e) => e.area === area) ?? { area };
  const next: SelRatingEntry = { area };
  const rating = change.rating === undefined ? prev.rating : (change.rating ?? undefined);
  const moment = change.moment === undefined ? prev.moment : change.moment.trim() || undefined;
  if (rating !== undefined) next.rating = rating;
  if (moment !== undefined) next.moment = moment;
  const others = current.filter((e) => e.area !== area);
  const all = next.rating !== undefined || next.moment !== undefined ? [...others, next] : others;
  const order = (key: string) => {
    const i = SEL_AREAS.findIndex((a) => a.key === key);
    return i < 0 ? SEL_AREAS.length : i;
  };
  return all.sort((a, b) => order(a.area) - order(b.area));
}

/**
 * The ratings as the drafter reads them, strongest first: for each rated area
 * the rubric's words for its level (never the number or the level's name, so
 * neither can reach a parent), whether the child is newly at the level or
 * secure in it, and the teacher's moment. Areas marked "not seen yet" come
 * back separately so the draft can leave them alone.
 */
export function selRatingLines(entries: readonly SelRatingEntry[]): { rated: string[]; notSeen: string[] } {
  const scored: { area: SelArea; score: number; moment?: string }[] = [];
  const notSeen: string[] = [];
  for (const area of SEL_AREAS) {
    const e = entries.find((x) => x.area === area.key);
    if (e?.rating === "not_seen") notSeen.push(area.label);
    else if (e && isSelScore(e.rating)) scored.push({ area, score: e.rating, moment: e.moment });
  }
  scored.sort((a, b) => b.score - a.score);
  const rated = scored.map(({ area, score, moment }) => {
    const { level, index, early } = selLevelOf(score);
    const where = early ? "newly at this level" : "secure at this level";
    return [
      `${area.label} (${area.summary.replace(/\.$/, "")}): ${where}.`,
      `At this level: ${level.summary} ${area.exemplars[index]}`,
      moment ? `The teacher's example: "${moment}"` : "No example from the teacher yet.",
    ].join(" ");
  });
  return { rated, notSeen };
}
