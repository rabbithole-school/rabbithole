/**
 * The synthetic-scholar PROFILE BUILDER — how the rehearsal cast is written.
 *
 * A four-turn conversation with one model, adapted from Griffith University's
 * iterative method for synthetic gifted-learner profiles (Ronksley-Pavia,
 * Ronksley-Pavia & Bigum 2025) plus a critique pass they didn't run:
 *
 *   1. composite   — a full picture of the child from a short seed entry
 *   2. specific    — every point turned into what a tutor would SEE in a chat
 *   3. critique    — find stereotypes, deficit framing and model-student drift,
 *                    then revise (it caught stereotypes in all three spike drafts)
 *   4. compress    — the exact SimProfile shape: a short tutor-facing dossier,
 *                    a kid-only backstory, observable traits
 *
 * Spike 2026-11-26 (drafts/spikes/2026-11-26-spike-5-synthetic-
 * profiles.md): profiles built this way made the simulated kids read like their
 * archetype (a cautious 2nd grader wrote 7–10 words a turn, not 40) and the
 * judge found a real flaw in Halving Shapes that the thin cast hid.
 *
 * Pure prompt text + JSON parsing only; the API call lives in buildCast.ts.
 * No real student data ever goes in: the seed is an archetype and a sketch.
 */
import type { SimProfile } from "../../../convex/lib/curriculumSimShared";

/** What the builder is given: the archetype, the facts it must keep, a sketch. */
export type ProfileSeed = {
  name: string;
  /** School grade ("Kindergarten", "Grade 1" … "Grade 5"); sets typing. */
  grade: string;
  /** The tutor's talk level; may run ahead of the grade. */
  readingLevel: string;
  archetype: string;
  /** Pronouns to use, so the builder doesn't pick them by stereotype. */
  pronouns: string;
  /** One to three sentences: the archetype's core behavior. */
  sketch: string;
  /** Carried through unchanged (the scripted arithmetic bug, adoptable #5). */
  misconception?: SimProfile["misconception"];
};

export const BUILDER_SYSTEM = `You help a teacher at a K-5 school for gifted learners build SYNTHETIC learner profiles. The profiles drive an AI that role-plays a child in a text chat with an AI tutor, so teachers can rehearse an activity before real kids see it. Every profile is a fictional composite and must never describe a real child.

The school's stance: these are gifted learners. Asynchronous development, intensity, sensitivity and quirks are normal parts of being gifted and are described plainly and warmly. Describe strengths first and specifically. Never use deficit or diagnostic framing: no disorders, no twice-exceptional or 2E labels, no IQ or test scores, no "struggles with", "weak", "shaky", "behavior problems" or "meltdowns". A difficulty is a relation between the child and a kind of task ("wants to see the whole picture before she'll commit to a step"), never a flaw in the child.

Leave out demographics entirely: no ethnicity, race, nationality, religion, family income or family structure, and never infer any of them from the child's name. Some names come from a set of robot avatars; write those children as ordinary children.`;

export const GIFTED_REFERENCE = `Published characteristics of gifted children you may draw on (pick only what fits this child; do not use all of them):
- Asynchronous development: intellectual reasoning runs ahead of age-typical emotional regulation, fine-motor skill (handwriting, typing) and social experience (Columbus Group, 1991; Silverman).
- Overexcitabilities: intellectual (relentless questioning, love of logic), imaginational (vivid inner worlds, invented scenarios), emotional (intensity, strong sense of fairness), psychomotor (restless energy, fast talk), sensual (Dabrowski; Piechowski).
- Renzulli's three rings: above-average ability, task commitment that switches on for self-chosen problems, creativity.
- "Rage to master" in a domain of interest; intense, sometimes encyclopedic interests (Winner, 1996).
- Preference for complexity and for the reason behind a rule; impatience with drill and with steps that seem pointless.
- Perfectionism and fear of being wrong in kids used to being "the smart one"; reluctance to guess (Schuler; Adelson).
- Under-challenge history: kids who learned to coast, finish fast, or hide what they know in a regular classroom.
- Verbal precocity: advanced vocabulary, sometimes used slightly off-target; humor and wordplay.
- Uneven profiles: e.g. strong visual-spatial reasoning with slower written output, or strong verbal reasoning with slower recall of number facts.
- Justice sensitivity: strong reactions when something seems unfair or arbitrary.`;

function seedBlock(seed: ProfileSeed): string {
  return [
    `- Name: ${seed.name}`,
    `- School grade: ${seed.grade}`,
    `- Reading level (the level the tutor talks at; it can run ahead of the grade): ${seed.readingLevel}`,
    `- Archetype: ${seed.archetype}`,
    `- Pronouns: ${seed.pronouns}`,
    `- Sketch: ${seed.sketch}`,
  ].join("\n");
}

export function stepComposite(seed: ProfileSeed): string {
  return `Here is a short entry for one member of our rehearsal cast:

${seedBlock(seed)}

${GIFTED_REFERENCE}

Write an initial composite profile of this child, keeping the archetype as the center of gravity. Use these headings (adapted from a research method for building synthetic gifted learner profiles):
1. Age and grade.
2. How the school came to know this child: what a parent or teacher first noticed, at what age, in plain observations (no tests, scores or diagnoses).
3. Strengths: specific, each with a concrete example.
4. Current interests: specific (not "animals" but which animals and what about them).
5. How this child thinks: their cognitive style, including where their profile is uneven.
6. School experiences so far that shaped their habits.
7. Home, only as it shows up in their learning (who they talk ideas over with, what they do after school). No demographics.
8. What happens, step by step, when the work gets hard or confusing.
9. What makes them light up.
10. How they type in a text chat: length of messages, vocabulary, spelling, capitals, how they hedge. Typing is a fine-motor skill, so it follows their AGE, not their reading level.`;
}

export const STEP_SPECIFIC = `Good start. Many of those points would describe lots of gifted kids. Make each one specific to THIS child. For every point under headings 3, 5, 8 and 10, add the concrete thing a tutor would see in a text chat, and write 2-3 sample lines this child might type at different moments: opening a session, stuck, surprised, bored. Keep the archetype's core behavior (from the original entry) at the center.`;

export const STEP_CRITIQUE = `Now critique the profile before we use it. Check for:
(a) deficit or diagnostic framing, including soft versions ("weak", "shaky", "gives up quickly");
(b) stereotypes: gender-coded interests or temperament, a culture, language or family detail carrying the child's identity or explaining how they learn, anything inferred from the name, a vague or stock family. Drop demographics altogether;
(c) "model student" drift, the most common failure of simulated kids. A real child this age is less articulate, less compliant and slower to understand than an AI expects. They misread questions, answer the question they wished you'd asked, get things confidently wrong, and say "idk" without elaborating. Make sure the profile gives the child concrete ways to be wrong and to be stuck that persist for several turns;
(d) overcorrection: wrong answers tied to one topic (a specific arithmetic bug, a fact about one subject) can't fire in most activities. This cast is reused across every K-5 subject, so the child's ways of being wrong should be reasoning habits that show up in any subject and grow out of THIS child's archetype. A cast is only useful if its kids are wrong in different ways, so give this child one or two habits that are distinctly theirs rather than a stock list every simulated kid gets;
(e) anything a tutor could not observe in a text chat (cut it or turn it into something observable);
(f) typing that doesn't match the child's age: a kindergartner types a few words at a time, a fifth grader a sentence or two.
List the problems you found in a few lines, then output the full revised profile.`;

export function stepCompress(seed: ProfileSeed): string {
  return `Finally, compress the revised profile into the exact JSON shape our simulator accepts. Keep "name", "grade", "readingLevel" and "archetype" exactly as in the original entry ("${seed.name}", "${seed.grade}", "${seed.readingLevel}", "${seed.archetype}").
- "dossier": at most 60 words, third person. This is ALL the tutor sees, like a teacher's note before a first session: learning patterns and strengths, and how this child tends to get stuck. No interests, no family, no sample lines.
- "backstory": at most 200 words, third person. Only the role-playing AI sees this: the child's specific interests, how they think, what happens when they're stuck and how they recover, and how they type. At most one learning-relevant clause about home.
- "traits": 5 to 7 strings. Each is one observable chat behavior, and at least four include a short sample line in quotes the child might type. Include at least two traits that describe how the child is wrong or stuck in ways that persist across turns and can show up in any subject, and one about how they type.
Output ONLY the JSON object, no code fence.`;
}

/** The four user turns, in order. */
export function builderSteps(seed: ProfileSeed): string[] {
  return [stepComposite(seed), STEP_SPECIFIC, STEP_CRITIQUE, stepCompress(seed)];
}

const DOSSIER_MAX_WORDS = 60;
const BACKSTORY_MAX_WORDS = 200;

const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * Parse the compress step's reply into a SimProfile, keeping the seed's fixed
 * fields (name, grade, readingLevel, archetype, misconception) no matter what
 * the model wrote. Throws on a malformed or out-of-bounds profile so a bad
 * build never lands in a cast file.
 */
export function parseBuiltProfile(raw: string, seed: ProfileSeed): SimProfile {
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
  const obj = JSON.parse(text) as Record<string, unknown>;
  const dossier = typeof obj.dossier === "string" ? obj.dossier.trim() : "";
  const backstory = typeof obj.backstory === "string" ? obj.backstory.trim() : "";
  const traits = Array.isArray(obj.traits)
    ? obj.traits.filter((t): t is string => typeof t === "string" && t.trim() !== "")
    : [];
  if (!dossier) throw new Error(`${seed.name}: built profile has no dossier`);
  if (!backstory) throw new Error(`${seed.name}: built profile has no backstory`);
  if (traits.length < 5 || traits.length > 7) {
    throw new Error(`${seed.name}: expected 5-7 traits, got ${traits.length}`);
  }
  // A little slack over the asked-for limits; far over means the model ignored them.
  if (wordCount(dossier) > DOSSIER_MAX_WORDS * 1.25) {
    throw new Error(`${seed.name}: dossier is ${wordCount(dossier)} words (limit ${DOSSIER_MAX_WORDS})`);
  }
  if (wordCount(backstory) > BACKSTORY_MAX_WORDS * 1.25) {
    throw new Error(`${seed.name}: backstory is ${wordCount(backstory)} words (limit ${BACKSTORY_MAX_WORDS})`);
  }
  return {
    name: seed.name,
    grade: seed.grade,
    readingLevel: seed.readingLevel,
    archetype: seed.archetype,
    dossier,
    backstory,
    traits: traits.map((t) => t.trim()),
    ...(seed.misconception ? { misconception: seed.misconception } : {}),
  };
}
