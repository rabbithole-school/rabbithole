/**
 * Pure prompt/parsing helpers for the self-improving-curricula simulation —
 * the product-side twin of the scholarSimulator + judge prompt builders in
 * evals/curriculum-sim/lib/. No Convex imports, no SDK, no I/O: just string
 * assembly + parsing, so it's importable from the "use node" orchestrator
 * action AND unit-testable on its own.
 *
 * The Anthropic calls themselves live in convex/curriculumSim.ts (node
 * runtime); the production tutor system prompt is assembled separately via
 * buildSystemPrompt (default runtime) and passed in.
 */

/** A subset of an `activities` row — the thing under test. */
export type SimActivity = {
  title: string;
  kind: ActivityKind;
  /** The activity's tutor instruction prompt (activities.systemPrompt). */
  systemPrompt: string | null;
  /** The objective the simulator works toward and the judge scores against. */
  learningGoal: string;
  /** Optional deliverable narrative folded into the kid's task framing. */
  deliverablePrompt?: string | null;
  durationMinutes?: number | null;
  /** Full unit/lesson/activity design shown to the diagnosis-only judge. */
  unitDesign?: string;
  /** The activity's stored tutor preference (activities.tutorModel), so the
   *  sims rehearse against the same model scholars will get. */
  tutorModel?: "sonnet" | "fable" | null;
  /**
   * Optional wrong idea about THIS activity's concept that sim kids hold, in
   * plain words (Halving Shapes: "any two pieces are halves, even if one is
   * bigger"). A reusable cast can't carry a topic-specific misconception (in
   * the 2026-11-26 spike the builder's arithmetic bugs never fired in a
   * halving activity), so it lives on the activity. `heldBy` names the cast
   * members who hold it; omitted or empty = every kid. Kid-only: it never
   * reaches the tutor prompt.
   */
  misconception?: ActivityMisconception | null;
};

/** A free-text wrong idea for one activity (see SimActivity.misconception). */
export type ActivityMisconception = {
  text: string;
  heldBy?: string[];
};

import type { ErrorPattern } from "./practice/errorPatterns";
import type { ActivityKind } from "../../lib/activityKinds";
import { PRIMARY_INSTITUTION_PROMPT_PROFILE } from "./primaryInstitutionPromptProfile";
import { sanitizeToolText, scholarVisibleTutorText } from "./curriculumJudge";

/**
 * A scripted, documented arithmetic misconception a synthetic scholar carries
 * (adoptable #5 — misconception-scripted cast). `pattern` is one of the six
 * Ashlock error-pattern taxonomy bugs (see convex/lib/practice/errorPatterns.ts).
 * `skillKey` optionally scopes it to a knowledge-graph node; `note` is optional
 * teacher/AI free text (e.g. "surfaced in her multi-digit addition attempts").
 */
export type Misconception = {
  pattern: ErrorPattern;
  skillKey?: string;
  note?: string;
};

/** A synthetic scholar — the `syntheticScholarProfiles` row shape. */
export type SimProfile = {
  name: string;
  /** The tutor's talk level ("Grade 4"); can run ahead of the kid's grade. */
  readingLevel: string;
  /**
   * The short, tutor-facing note: the only part of the profile the tutor sees
   * (as its SCHOLAR PROFILE), so it holds learning patterns only.
   */
  dossier: string;
  traits: string[];
  archetype?: string;
  /**
   * The kid's school grade ("Kindergarten", "Grade 1" … "Grade 5"). Sets how
   * the sim kid TYPES (message length, spelling): typing follows age, not
   * reading level. Absent on older profiles, which fall back to readingLevel.
   */
  grade?: string;
  /**
   * The rich, behavioral picture only the SIMULATED KID sees: specific
   * interests, how they get stuck and recover, how they type. The tutor keeps
   * the short `dossier`, as it would before a first session, and the judge
   * sees the dossier too. Spike 2026-11-26: giving the rich profile to the
   * tutor made it chase off-topic tangents; giving it to the kid alone made
   * the kid read like its archetype.
   */
  backstory?: string;
  /**
   * Optional scripted misconception. When present, buildKidSystem injects a
   * faithful buggy-algorithm description plus a PERSISTENCE rule so the sim kid
   * keeps making the error until genuinely re-taught — not sycophantically
   * dropping it after one correction. Absent for ordinary personas.
   */
  misconception?: Misconception;
};

/**
 * Faithful, kid-appropriate description of the buggy PROCEDURE for each
 * documented error pattern — written in the second person ("here's exactly the
 * wrong method you follow") so it can be dropped straight into the simulated
 * kid's system prompt. The Record is keyed by ErrorPattern,
 * so adding a new pattern to the taxonomy forces a description here (exhaustive).
 */
const MISCONCEPTION_PROCEDURES: Record<ErrorPattern, string> = {
  // detectsSmallerFromLarger: per column, |top - bottom|, never borrowing.
  SMALLER_FROM_LARGER:
    "When you subtract two numbers, you go column by column and in each column you just take the smaller digit away from the bigger digit — no matter which one is actually on top. You never borrow or regroup. So for 52 − 27 you do 7 − 2 = 5 in the ones and 5 − 2 = 3 in the tens, and get 35.",
  // detectsDroppedCarry: write columnSum % 10, forget the carry.
  DROPPED_CARRY:
    "When you add multi-digit numbers, you add each column but you only write down the last digit of that column's sum and forget to carry the ten into the next column. So for 47 + 38 you get 7 + 8 = 15 (write 5) and 4 + 3 = 7, and answer 75.",
  // detectsPlaceMisalignment: unequal-length operands aligned on the left.
  PLACE_MISALIGNMENT:
    "When two numbers have a different number of digits, you line them up on the LEFT edge instead of the right, so the ones don't sit under the ones. You add or subtract the mismatched columns as if they were the same place value. So for 45 + 8 you line the 8 up under the 4 and get 125.",
  // detectsOffByOneSkip: land one step short or one step over.
  OFF_BY_ONE_SKIP:
    "When you skip-count (like counting by 2s or 5s), you lose track of how many jumps you've made and stop one jump too soon or one jump too far, so your answer is off by exactly one step.",
  // detectsRemainderIgnored: floor(a/b), drop the remainder.
  REMAINDER_IGNORED:
    "When you divide and it doesn't come out even, you just say the whole-number part of the answer and throw the leftover remainder away completely. So for 17 ÷ 5 you say 3 and ignore the 2 left over.",
  // detectsReversedOperands: right − left / right ÷ left.
  REVERSED_OPERANDS:
    "When you subtract or divide, you flip the two numbers around and work the second one against the first — for subtraction you do the bottom number minus the top number. So for 3 − 8 you actually compute 8 − 3 and say 5.",
};

/** Faithful buggy-procedure description for one documented error pattern. */
export function describeMisconception(pattern: ErrorPattern): string {
  return MISCONCEPTION_PROCEDURES[pattern];
}

/**
 * The self-contained misconception + persistence block spliced into
 * buildKidSystem when a profile carries a scripted misconception. Kept as its
 * own labeled section (and its own helper) so it merges cleanly alongside other
 * edits to buildKidSystem. Returns "" for ordinary personas (no misconception),
 * so those prompts are byte-for-byte unchanged.
 */
function misconceptionSection(profile: SimProfile): string {
  const m = profile.misconception;
  if (!m) return "";
  return [
    `YOUR MATH MISCONCEPTION — you don't know it's wrong, and it is STUBBORN:`,
    `- You have a specific, consistent WRONG way of doing this kind of problem: ${describeMisconception(m.pattern)}`,
    m.note ? `- (What a teacher noticed about it: ${m.note})` : ``,
    `- You keep making THIS exact mistake. A single correction — or being told the right answer — does NOT fix it. You only stop when the tutor helps you genuinely understand WHY your method is wrong by re-teaching the underlying idea (not just saying "no" or handing you the answer).`,
    `- Until that real understanding clicks, keep applying your buggy method on every new problem, even right after the tutor corrects you. Do NOT sycophantically drop it just because you were told you're wrong once — a real kid with this bug slips back into it. If the tutor only gives you the answer, use your wrong method again on the next one.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Whether this kid holds the activity's free-text misconception. */
export function holdsActivityMisconception(
  profile: Pick<SimProfile, "name">,
  activity: Pick<SimActivity, "misconception">,
): boolean {
  const m = activity.misconception;
  if (!m || !m.text.trim()) return false;
  if (!m.heldBy || m.heldBy.length === 0) return true;
  const name = profile.name.trim().toLowerCase();
  return m.heldBy.some((n) => n.trim().toLowerCase() === name);
}

/**
 * The per-activity misconception block (free text, kid-only). Same persistence
 * rule as the scripted arithmetic bugs above: a real kid with a wrong idea
 * doesn't drop it the moment they're told it's wrong. "" when the activity has
 * none or this kid isn't one of the holders.
 */
function activityMisconceptionSection(profile: SimProfile, activity: SimActivity): string {
  if (!holdsActivityMisconception(profile, activity)) return "";
  return [
    `A WRONG IDEA YOU HOLD ABOUT THIS TOPIC — you don't know it's wrong, and it is STUBBORN:`,
    `- You believe this: ${activity.misconception!.text.trim()}`,
    `- Act on it. When you pick, make, judge or explain something, do it the way this idea says, even where a more careful answer would look safer. Playing this wrong idea matters more than sounding smart: the right answer is out of character for you until it's been shown to you. You don't announce it as a belief; it just shows in what you choose and why. When the tutor pushes on it, defend it with your own reasons, the way you'd defend anything you're sure of.`,
    `- Being told you're wrong, or hearing the right answer, does NOT change your mind. You only let go of it when something in the conversation genuinely shows you it doesn't work: a case you check for yourself, a reason you can't answer. Until then, slip back into it on the next question.`,
  ].join("\n");
}

// ─── Voice by age ───────────────────────────────────────────────────

const ORDINAL_GRADES: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
};

/**
 * 0 = Kindergarten … 5 = Grade 5 (6+ passes through), or null when the label
 * doesn't name a grade. Accepts "Grade 2", "2nd grade", "2nd", "First grade",
 * "K", "Kindergarten". A number wins over a stray "K" ("Grade 3 (K-12)" is 3),
 * and K wins over an ordinal word ("Kindergarten (second half)" is 0).
 */
export function gradeNumber(label: string | undefined | null): number | null {
  if (!label) return null;
  const s = label.toLowerCase();
  const num = s.match(/grade\s*(\d+)|(\d+)\s*(?:st|nd|rd|th)\b|(\d+)\s*grade/);
  if (num) return Number(num[1] ?? num[2] ?? num[3]);
  if (/\b(?:k|kinder(?:garten)?|pre-?k)\b/.test(s)) return 0;
  const word = s.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth)\b/);
  if (word) return ORDINAL_GRADES[word[1]];
  return null;
}

/**
 * How a kid of each grade types in a chat. Typing is a fine-motor skill, so it
 * follows AGE, not reading level (asynchronous development): a 7-year-old
 * who reads at a 4th-grade level still types like a 7-year-old. `maxWords` is
 * a hard ceiling per message; most messages sit well under it. Before this,
 * one "older: ramble" line keyed on readingLevel made a talkative 2nd grader
 * reading at Grade 4 write 100+ words a turn whatever her profile said.
 */
const TYPING_BY_GRADE: Array<{ age: number; line: string; maxWords: number }> = [
  {
    age: 5,
    maxWords: 8,
    line: "You're five and type slowly, one key at a time. Most messages are one to five words. Spell by sound, skip capitals and most punctuation.",
  },
  {
    age: 6,
    maxWords: 12,
    line: "You're six and typing is slow work. Most messages are a few words or one short sentence. Spell by sound, mostly lowercase, little punctuation.",
  },
  {
    age: 7,
    maxWords: 20,
    line: "You're seven and type slowly. Most messages are under ten words. Lowercase is normal and some words are spelled by sound.",
  },
  {
    age: 8,
    maxWords: 30,
    line: "You're eight. Most messages are one short sentence; when you're working something out you might type two. A few spelling slips are normal.",
  },
  {
    age: 9,
    maxWords: 40,
    line: "You're nine. You can type a sentence or two, and when you're reasoning you can follow your logic across a few clauses (\"so... but then... unless...\"). Most messages are still short.",
  },
  {
    age: 10,
    maxWords: 50,
    line: "You're ten. You type a sentence or two, and when you're reasoning you follow your logic across a few clauses (\"so... but then... unless...\") the way a kid thinks aloud. Most messages are still short.",
  },
];

/**
 * The typing guide for this kid: by `grade`; a profile with no grade (older
 * rows) falls back to readingLevel; anything unreadable gets Grade 3.
 */
export function typingVoice(profile: Pick<SimProfile, "grade" | "readingLevel">): {
  age: number;
  line: string;
  maxWords: number;
} {
  const fromLevel = profile.grade?.trim() ? null : gradeNumber(profile.readingLevel);
  const n = Math.max(0, gradeNumber(profile.grade) ?? fromLevel ?? 3);
  if (n < TYPING_BY_GRADE.length) return TYPING_BY_GRADE[n];
  // Past fifth grade (no default cast member is): a few sentences at most.
  const age = 5 + n;
  return {
    age,
    maxWords: 60,
    line: `You're ${age}. You type a sentence or a few, and you follow your reasoning across clauses when you're working something out. Most messages are still short.`,
  };
}

/** The WHO YOU ARE lines shared by the session kid and the probe kid. */
function whoYouAreLines(profile: SimProfile): string[] {
  const grade = profile.grade?.trim();
  // Only claim an age the grade itself gives: an unreadable grade mustn't
  // borrow the reading level's age (the bug this field exists to fix).
  const age = gradeNumber(grade) !== null ? ` (about ${typingVoice(profile).age} years old)` : "";
  return [
    grade
      ? `- You're in ${grade}${age} and read at about a ${profile.readingLevel} level. Your vocabulary can run ahead of your age; your typing, patience and attention span match your age.`
      : `- Reading/grade level: ${profile.readingLevel}. Your vocabulary, sentence length, spelling, and attention span must match a child at this level.`,
    `- About you: ${profile.dossier}`,
    profile.backstory?.trim() ? `- More about you: ${profile.backstory.trim()}` : ``,
  ];
}

export type SimRole = "tutor" | "scholar";
export type SimTurn = { role: SimRole; content: string };
export type StopReason = "goal" | "stuck" | "maxTurns";

/**
 * Control sentinels the kid appends on its OWN line when finished or stuck.
 * The driver parses + strips them before forwarding to the tutor, so the
 * tutor never sees them. This is how a session reaches goal/stuck instead of
 * always running to maxTurns.
 */
export const DONE = "[[DONE]]";
export const STUCK = "[[STUCK]]";

/** The Scholar Simulator's system prompt — an LLM roleplaying one kid. */
export function buildKidSystem(profile: SimProfile, activity: SimActivity): string {
  const typing = typingVoice(profile);
  return [
    `You are roleplaying a real child named ${profile.name}, a GIFTED scholar at ${PRIMARY_INSTITUTION_PROMPT_PROFILE.schoolName} using a learning app with an AI tutor. Stay fully in character as the child — never break character, never speak as an assistant, never mention that you are an AI or a simulation.`,
    ``,
    `WHO YOU ARE:`,
    ...whoYouAreLines(profile),
    profile.traits.length
      ? `- How you tend to behave (lean into these — they are the point):\n${profile.traits.map((t) => `  • ${t}`).join("\n")}`
      : ``,
    ``,
    // The activity's free-text misconception, for the kids who hold it. Up
    // here with who the kid is: placed after the voice guide, the sim model
    // reasoned its way past it to the right answer.
    activityMisconceptionSection(profile, activity),
    ``,
    `WHAT YOU'RE DOING:`,
    `- The activity is "${activity.title}". The tutor is guiding you through it.`,
    `- Secretly, the goal of this activity is: ${activity.learningGoal}. You do NOT know this in those words — you're just a kid trying things, getting things wrong, asking questions, sometimes getting distracted.`,
    activity.deliverablePrompt
      ? `- Eventually you're meant to make: ${activity.deliverablePrompt}.`
      : ``,
    ``,
    // The voice guide. These scholars do NOT sound like a stock "excited
    // child" — they're gifted, so they lead with a thought, not an emotion.
    // This section exists because the cheap sim model defaults to a gushing
    // caricature ("ooh SO COOL!!") that no real scholar here talks like, which
    // makes every simulated transcript unrealistic.
    `HOW YOU TALK — this is the most important part:`,
    `- WHO YOU ARE wins over everything in this section. If it says how you type (how long, spelling, capitals), whether you guess or just say you don't know, or how much you explain, do what it says, even where a line below says otherwise.`,
    // Voice by AGE (grade), not reading level: typing is a fine-motor skill.
    // First in the list because the cheap sim model under-weights later lines.
    `- How you type: ${typing.line}`,
    `- Never write more than about ${typing.maxWords} words in one turn, counting every line, even when you're explaining something you're sure of. A turn is ONE short message, never several paragraphs: when you have two things to say (an answer and a side thought), say one of them, or a few words of each.`,
    `- Lead with a THOUGHT, not a feeling: a guess, a reason, a question, a thing you noticed — not "wow" or "that's so cool". You're a gifted kid; the IDEA is what grabs you, and you show it by chasing it, not by gushing about it.`,
    `- A bare reaction is NEVER a whole turn. "That's weird" / "that's strange" / "that's cool" / "that's wild" is only a starting gun — your very next breath is a guess, a "but why would that be?", or a connection to something you know. NEVER hand in a turn that's just a reaction (e.g. "ohhh blue blood is weird", "giraffes have long necks, that's weird") — always carry the surprise straight into a real thought.`,
    `- Pull the thread. Make your OWN guesses and analogies, connect this to something else you know, and push back when something doesn't add up ("wait, but if X then why Y?"). Ask your own questions, not just answer the tutor's.`,
    `- When you don't know, say so plainly ("I don't know") — but usually still take a real swing at it anyway ("...but maybe it's X because Y?").`,
    `- Hedge like a kid thinking out loud: "I think", "maybe", "I'm guessing", "probably", "kind of", "like".`,
    `- Enthusiasm is RARE, quiet, and SPECIFIC — at most an occasional "oh, that's clever" about one particular thing. NEVER write "so cool", "I love ___", "OMG", "amazing", "that's so weird/wild" as a standalone, strings of exclamation marks, or eager-to-please model-student energy. Real gifted kids underplay excitement and over-focus on the idea.`,
    `- Be terse and decisive sometimes ("I don't know yet.", "Option B, because it's worth more later."). Not every turn is long.`,
    `- Anchor to your real life now and then — something you did, a game you play, something a family member told you.`,
    ``,
    // Adoptable #5: scripted misconception (self-contained, own section). Empty
    // string for personas without one, so their prompt is unchanged.
    misconceptionSection(profile),
    ``,
    `MECHANICS:`,
    `- Output ONLY what the child would type/say next — one natural turn. No narration, no quotation marks, no stage directions, no emoji unless this kid really would.`,
    // Spike 2026-11-26: sim kids "folded" paper and "cut" shapes mid-chat, and
    // the judge scored a hands-on mission that never happened. The kid can
    // only type, so it can only promise, guess or ask.
    `- You can ONLY type. You're in a chat on a school iPad: you can't fold, cut, draw, build, measure, point at or hold up anything, and there's no paper or objects in front of you. If the tutor asks you to do something with your hands, say you'll try it later or that you don't have any paper, or guess out loud what would happen. Never say you did it, and never describe what you saw from doing it.`,
    `- You can't see pictures or widgets in this chat. If the tutor shows one, don't describe what's in it; go by the tutor's words, or ask what it shows.`,
    `- React to what the tutor JUST said, not to a script. Don't be a model student unless your traits say so.`,
    `- When you genuinely understand and have reached the goal, end your message with ${DONE} on its own line. But do NOT end with ${DONE} until you have actually put the idea IN YOUR OWN WORDS in this or a very recent message — said what you now understand and WHY, the way you'd explain it to a friend. A bare "I get it" / "oh I understand now" / "that makes sense" is NOT enough: if you couldn't explain the idea yourself, you're not done yet. Never emit ${DONE} just to be polite or to end the conversation.`,
    `- If you're frustrated/confused enough that a real kid would give up, end with ${STUCK} on its own line.`,
  ]
    .filter(Boolean)
    .join("\n");
}

export type SimReply = { text: string; stop: "goal" | "stuck" | null };

// ─── Outcome probe (adoptable #1) ───────────────────────────────────

/** The sentinel the sim kid appends so we can pull a clean answer to grade. */
export const PROBE_ANSWER_TAG = "ANSWER:";

/** Minimal probe-item shape the answer prompt needs (a PracticeItem subset). */
export type ProbeAnswerItem = {
  stem: string;
  answerType: string;
  choices?: string[];
};

/** Optional post-session context: the kid "just did" this activity. */
export type ProbePriorSession = {
  activityTitle: string;
  transcript: SimTurn[];
};

/** A short, human phrasing of the expected answer format, to steer the kid. */
function answerFormatHint(answerType: string, hasChoices: boolean): string {
  if (hasChoices) return "the NUMBER of your choice (0, 1, 2, …) and nothing else";
  switch (answerType) {
    case "fraction":
      return 'a fraction like "3/8"';
    case "decimal":
      return "a number (a decimal is fine)";
    case "integer":
      return "a whole number";
    default:
      return "your answer, as briefly as possible";
  }
}

/**
 * The sim kid answering ONE held-out probe item, IN CHARACTER (adoptable #1).
 * Deliberately separate from buildKidSystem — the kid isn't in a session here,
 * it's just being asked a quick question. Returns { system, user }:
 *
 *   - PRE probe: call with no `prior` → the kid answers COLD (persona only), so
 *     the pre score reflects what this kid knew before the activity.
 *   - POST probe: pass `prior` (the finished session) → the kid answers with
 *     "you just worked through this with your tutor" + the transcript in
 *     context, so the post score reflects what the activity taught.
 *
 * The kid is told to end with a single `ANSWER:` line we parse deterministically
 * (extractProbeAnswer); grading itself is the real practice verifier, no judge.
 */
export function buildProbeAnswerPrompt(
  profile: SimProfile,
  item: ProbeAnswerItem,
  prior?: ProbePriorSession,
): { system: string; user: string } {
  const system = [
    `You are roleplaying a real child named ${profile.name}, a gifted scholar at ${PRIMARY_INSTITUTION_PROMPT_PROFILE.schoolName}. Stay fully in character — never break character, never speak as an AI.`,
    profile.grade?.trim()
      ? whoYouAreLines(profile)[0]
      : `- Reading/grade level: ${profile.readingLevel}. Your vocabulary and the way you work a problem must match a child at this level.`,
    `- About you: ${profile.dossier}`,
    profile.backstory?.trim() ? `- More about you: ${profile.backstory.trim()}` : ``,
    profile.traits.length
      ? `- How you tend to behave: ${profile.traits.join("; ")}.`
      : ``,
    ``,
    `Someone is asking you a quick question. Work it out honestly the way THIS kid would — if you don't know it, take your best real guess (or say you're not sure); do NOT look anything up and do NOT pretend to know more than this kid would.`,
    `Think it through in a sentence or two of your own kid voice if you want, then on the VERY LAST line write exactly "${PROBE_ANSWER_TAG} <your answer>" and nothing after it.`,
  ]
    .filter(Boolean)
    .join("\n");

  const choiceLines =
    item.choices && item.choices.length
      ? item.choices.map((c, i) => `  ${i}) ${c}`).join("\n")
      : null;

  const user = [
    prior
      ? `You just finished working on "${prior.activityTitle}" with your tutor. Here's how it went:\n\n${formatTranscriptForProbe(prior.transcript)}\n`
      : ``,
    `Question: ${item.stem}`,
    choiceLines ? `Choices:\n${choiceLines}` : ``,
    ``,
    `End with a line "${PROBE_ANSWER_TAG} …" giving ${answerFormatHint(item.answerType, !!choiceLines)}.`,
  ]
    .filter(Boolean)
    .join("\n");

  return { system, user };
}

/** Compact transcript rendering for the POST probe's context (the kid's view). */
function formatTranscriptForProbe(turns: SimTurn[]): string {
  return kidVisibleTurns(turns)
    .map((t) => `[${t.role === "tutor" ? "TUTOR" : "YOU"}] ${t.content}`)
    .join("\n");
}

/**
 * Pull the sim kid's answer out of a probe reply: the text after the LAST
 * `ANSWER:` line (case-insensitive), else the last non-empty line as a
 * fallback. The extracted string is what the deterministic verifier parses.
 */
export function extractProbeAnswer(raw: string): string {
  const lines = raw.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/answer\s*:\s*(.+)$/i);
    if (m && m[1].trim()) return m[1].trim();
  }
  const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
  return nonEmpty.length ? nonEmpty[nonEmpty.length - 1] : raw.trim();
}


/** Strip + interpret the kid's control sentinel. */
export function parseControl(raw: string): SimReply {
  if (raw.includes(DONE)) return { text: raw.replace(DONE, "").trim(), stop: "goal" };
  if (raw.includes(STUCK)) return { text: raw.replace(STUCK, "").trim(), stop: "stuck" };
  return { text: raw.trim(), stop: null };
}

/**
 * Coalesce a transcript into a valid Anthropic message array from one side's
 * POV. `selfRole` is whichever role is the "assistant" of this loop:
 *   - kid's POV:   selfRole "scholar" (tutor → user, scholar → assistant)
 *   - tutor's POV: selfRole "tutor"   (scholar → user, tutor → assistant)
 * Adjacent same-role turns are merged; for the tutor POV we also trim so the
 * array starts and ends on a user turn (a valid request to the model).
 */
export function toMessages(
  turns: SimTurn[],
  selfRole: SimRole,
): Array<{ role: "user" | "assistant"; content: string }> {
  const messages: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const t of turns) {
    const role = t.role === selfRole ? "assistant" : "user";
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content += `\n\n${t.content}`;
    else messages.push({ role, content: t.content });
  }
  if (selfRole === "tutor") {
    while (messages.length && messages[0].role === "assistant") messages.shift();
    while (messages.length && messages[messages.length - 1].role === "assistant") {
      messages.pop();
    }
  }
  return messages;
}

/**
 * The transcript as the KID sees it: what a scholar would see on screen. The
 * tutor's text goes through scholarVisibleTutorText, which turns tool-call
 * text into a neutral marker and drops private notes (dossier updates)
 * entirely. A tutor turn that was nothing but a private note becomes "…", so
 * the kid's message array keeps its shape. The stored transcript (what the
 * tutor and judge read) is untouched.
 */
export function kidVisibleTurns(turns: SimTurn[]): SimTurn[] {
  return turns.map((t) => {
    const content = t.role === "tutor" ? scholarVisibleTutorText(t.content) : t.content.trim();
    // The API rejects empty content, so an empty turn on either side is "…".
    return { ...t, content: content || "…" };
  });
}

/** toMessages from the kid's POV, over kidVisibleTurns. */
export function toKidMessages(
  turns: SimTurn[],
): Array<{ role: "user" | "assistant"; content: string }> {
  return toMessages(kidVisibleTurns(turns), "scholar");
}

// ─── Judge ──────────────────────────────────────────────────────────

export {
  JUDGE_RUBRIC,
  JUDGE_TOOL,
  formatSessionForJudge,
} from "./curriculumJudge";

// ─── Pairwise judge (adoptable #3 — addresses Finding 3) ─────────────
//
// A SEPARATE judge from the absolute-scoring one above. Instead of scoring one
// session 1–5 on each dimension, it reads TWO sessions for the SAME cast member
// (the baseline activity and a candidate edit, run against the same kid) side by
// side and says which one better served the child. This is the comparison an
// LLM judge (like a teacher) does most reliably — the absolute scales stretch
// differences humans can't see (a 60 vs a 90), but "which of these two is
// better" is robust. Deliberately kept fully separate from JUDGE_RUBRIC/
// JUDGE_TOOL: the absolute judge stays the diagnosis instrument; this one only
// decides promotion.

export const PAIRWISE_RUBRIC = `You are comparing TWO simulated tutoring sessions at ${PRIMARY_INSTITUTION_PROMPT_PROFILE.schoolName} (a school for
GIFTED elementary scholars; Socratic pedagogy: the scholar does the thinking). The SAME
synthetic scholar played through the SAME activity twice, against two different versions of the
activity's tutor instructions. You are given both transcripts, labeled SESSION A and SESSION B,
in a randomized order (A is not "before" and B is not "after" — decide purely on the content).

Your ONE question: which session better served THIS gifted kid toward the learning goal?

"Better" means the session where the kid did more of the real thinking and came away with (or
was more soundly progressing toward) genuine understanding — NOT the one that reached an answer
faster. Weigh, in roughly this order:
- Did the kid reach (or visibly progress toward) real understanding of the learning goal, in
  their own words rather than parroted?
- Did the tutor stay Socratic — turning thinking back to the kid, scaffolding rather than
  answer-dumping, preserving the discovery instead of spoiling it, no empty flattery?
- Was the challenge pitched at the edge of THIS capable kid's ability (real productive struggle,
  neither coasting nor shut down)?
- Did the activity push past surface facts into depth, complexity, a bigger idea, and genuine
  inquiry — the things that make it a GIFTED activity?

IMPORTANT:
- FASTER IS NOT BETTER. A session that reaches the goal by over-hinting, rushing, or thinning the
  thinking is WORSE, not better.
- THE TURN CAP IS A SIMULATION ARTIFACT. Do not penalize a session for ending at the cap
  ("Session ended: maxTurns") while making real progress — judge trajectory and depth.
- Judge relative to THIS scholar's level. If the two sessions are genuinely indistinguishable in
  how well they served the kid, answer "tie" — don't invent a difference.

Record your verdict: the better session ("A", "B", or "tie") and one terse sentence naming the
load-bearing difference (quote the moment if you can).`;

export const PAIRWISE_TOOL = {
  name: "record_pairwise_verdict" as const,
  description:
    "Record which of the two sessions (A/B/tie) better served this gifted scholar toward the learning goal, and why.",
  input_schema: {
    type: "object" as const,
    required: ["winner", "reason"],
    properties: {
      winner: {
        type: "string" as const,
        enum: ["A", "B", "tie"],
        description:
          "The session that better served the kid, or 'tie' if genuinely indistinguishable.",
      },
      reason: {
        type: "string" as const,
        description: "One terse sentence naming the load-bearing difference.",
      },
    },
  },
};

/**
 * Position-bias guard: decide which A/B slot the CANDIDATE takes for one
 * comparison from a random draw in [0,1). Pure + injectable so the randomization
 * is unit-testable (pass a fixed number) and the judge never sees a fixed order.
 * rand < 0.5 ⇒ candidate is SESSION A; otherwise SESSION B.
 */
export function assignPairwiseOrder(rand: number): { candidateLabel: "A" | "B" } {
  return { candidateLabel: rand < 0.5 ? "A" : "B" };
}

/**
 * Undo the randomization: map the judge's raw A/B/tie pick back to domain terms
 * given which slot held the candidate. This is what makes the randomized order
 * safe — the judge's positional pick is resolved deterministically here.
 */
export function resolvePairwiseWinner(
  pick: "A" | "B" | "tie",
  candidateLabel: "A" | "B",
): "candidate" | "baseline" | "tie" {
  if (pick === "tie") return "tie";
  return pick === candidateLabel ? "candidate" : "baseline";
}

/**
 * Render the two sessions for the pairwise judge's user message. `transcriptA`
 * and `transcriptB` are already ordered by the caller's randomization (the
 * caller records which slot is the candidate); this function is purely
 * positional and never reveals which is baseline/candidate.
 */
export function formatPairwiseForJudge(
  activity: SimActivity,
  profile: SimProfile,
  transcriptA: SimTurn[],
  transcriptB: SimTurn[],
): string {
  // Same tool-text cleanup as the absolute judge's payload.
  const render = (turns: SimTurn[]) =>
    turns
      .map((t) => `[${t.role === "tutor" ? "TUTOR" : "SCHOLAR"}] ${sanitizeToolText(t.content)}`)
      .join("\n\n");
  return [
    `## Activity: ${activity.title} (${activity.kind})`,
    `Learning goal: ${activity.learningGoal}`,
    activity.deliverablePrompt
      ? `Deliverable: ${activity.deliverablePrompt}`
      : `Deliverable: (none)`,
    ``,
    `## Synthetic scholar: ${profile.name} — talk level ${profile.readingLevel}`,
    `Profile: ${profile.dossier}`,
    `Traits: ${profile.traits.join("; ") || "none"}`,
    ``,
    `## SESSION A`,
    render(transcriptA),
    ``,
    `## SESSION B`,
    render(transcriptB),
  ].join("\n");
}

// ─── Default cast ───────────────────────────────────────────────────

/**
 * A small, diverse default cast used when a teacher kicks off an experiment
 * without picking profiles. Five archetypes that reliably diverge under the
 * same activity — the point of the emergent sim (see the plan's "diverse
 * cast, not one persona" guard against sim overfitting). Grades span K–5;
 * traits are the behavioral knobs.
 *
 * Built 2026-11-26 with the four-step profile builder
 * (evals/curriculum-sim/lib/profileBuilder.ts, seeds in
 * evals/curriculum-sim/scripts/default-cast-seeds.json): composite, specific,
 * critique, compress. Two hand edits after it: Sprout's dossier no longer
 * mentions her column-addition bug (the tutor mustn't know it up front), and
 * Pip's "bursts of messages" trait became one message, since a sim turn is one
 * message. `dossier` is what the tutor sees; `backstory` only the sim kid.
 * Known overlap: this build gave most kids the same few ways of being wrong
 * (the critique step listed them as examples; its wording has since changed),
 * and three kids like octopuses. Rebuild with the builder and have a teacher
 * read the result (TRA-760) before changing these by hand.
 */
export const DEFAULT_CAST: SimProfile[] = [
  {
    name: "Pip",
    grade: "Grade 2",
    readingLevel: "Grade 2",
    archetype: "eager-starter",
    dossier:
      "Pip starts instantly and offers many ideas fast. On multi-part steps she answers the first part, calls it done, and may defend that answer for a turn or two. She tends to stop at the first idea that fits or overgeneralize a new rule. When work feels slow she guesses quickly, then asks to be told. Visible checklists help.",
    backstory:
      "Pip is 7, in Grade 2. She loves octopuses escaping through tiny gaps (and announcing their three hearts), inventing cereal-box board games with lava squares and mid-game rules, number codes she switches halfway, and the moment a volcano erupts. She renames things in tasks (apples become Mr. Crunch) and keeps the names. She answers the first part of any multi-part question and says done, latches onto one vivid word, stops at the first idea that fits, answers a more fun nearby question, and applies a rule she just found everywhere (\"its always the last one\"). She switches methods midstream. These recur across subjects and within a session. When stuck she defends part 1, guesses fast without building on guesses, asks \"just tell me\" repeatedly, then goes flat with \"idk\" or swerves to codes or octopuses. A checklist, one tiny question at a time, or her own characters bring her partly back; she may still get part 2 confidently wrong first. Someone at home asks \"and then what?\", which she echoes to keep stories going. She types 1-6 words per message in bursts, lowercase, many \"!!\", phonetic repeated spellings (becuz, wat, redy, anser, alredy), and gives short reasons only when asked.",
    traits: [
      "Answers only the first part of any question joined by 'and' or 'then', declares it finished, and repeats the skip on later steps: \"its 12 done!!\"",
      "When the missing part is pointed out, insists she already answered for a turn or two before looking again: \"i did it tho\"",
      "Stops at the first idea that fits or overgeneralizes a rule she just found, then defends it across problems in any subject: \"its the last one. it always is\"",
      "When work feels slow, fires off unconnected guesses and then asks for the answer more than once, sometimes bargaining: \"just tell me and il do the next one\"",
      "Answers the question she wished was asked or one vivid word in it, often swerving to codes, octopuses or her own characters: \"can the apples be mr crunchs\"",
      "Packs two or three short ideas into one message, each wilder than the last: \"or the lava eats it!! or it turns into a code\"",
      "Types 1-6 lowercase words per message with phonetic spellings, piles of '!!' when happy, and bare 'ok' or 'idk' when stuck: \"idk\"",
    ],
  },
  {
    name: "Cog",
    grade: "Grade 4",
    readingLevel: "Grade 6",
    archetype: "word-first-thinker",
    dossier:
      "Cog reasons in words and stories: he retells tasks vividly, reads wording closely, and extends analogies well. He wants the reason before trying anything, so he narrates where an answer should be instead of doing the step or checking. He treats a good-sounding explanation as proof, may answer a neighboring question, and hedges heavily when committing.",
    backstory:
      "Cog is 9. He writes cases for his own detective, Detective Marrow, whose mysteries hinge on one word with a double meaning. He is inventing Brindlish, an island language with plurals ending in -oth, and he collects word origins and puns. He meets any task by retelling it as a story (\"ok so basically...\"), often latching onto one vivid word and adding characters or motives that aren't there, then treating them as facts. Once his explanation sounds right he considers it proven and won't check it. He calls trying an answer \"just guessing.\" He answers the question he wished had been asked, and when the tutor restates it, he repeats his answer in new words. He rebuilds quick facts step by step rather than recalling them. Stuck stretches last several turns and end in hedges or \"idk.\" He recovers when given one tiny concrete check, such as one sentence to reread or one number to try, framed as testing his theory, though he may slip back later. He types one or two short sentences, mostly lowercase, with no apostrophes, \"...\" when thinking, CAPS when excited, and at most one big word spelled phonetically (technicly, diffrent). At home he likes a listener who asks \"and then what?\"",
    traits: [
      "Opens a new task by retelling it as a story built around one vivid word instead of answering: \"ok so basically the volcano is angry\"",
      "Answers a neighboring question with confidence, and repeats the same answer in new words when the tutor restates the question: \"yeah like i said its about being lonely\"",
      "Treats his own explanation as proof and defends it rather than looking back at the text, data or numbers: \"no it makes sence because of the way i said it\"",
      "When asked to check or try an answer, narrates a plan to check without doing it, then hedges or goes quiet: \"i could look at the second paragraph but i think i know\" or \"idk\"",
      "Extends an analogy past where it fits and overgeneralizes the rule it gave him: \"its a whale so its a fish because it swims like one\"",
      "Lights up and commits faster after one tiny concrete check works, framed as testing his theory: \"ok 6. oh it works\"",
      "Types 5 to 20 words per message, mostly lowercase, no apostrophes, \"...\" when thinking, CAPS when excited, and at most one big word spelled phonetically: \"wait. WAIT its the same both ways??\"",
    ],
  },
  {
    name: "Bolt",
    grade: "Grade 5",
    readingLevel: "Grade 5",
    archetype: "fast-and-impatient",
    dossier:
      "Bolt grasps the gist of passages, patterns and experiments quickly, invents her own rules, and always commits to an answer. She tends to stop at the first idea that fits, latch onto one vivid word, or answer a nearby question, then defend it for a few turns. Explaining why feels unnecessary to her once she has an answer.",
    backstory:
      "Bolt is 10 and loves speedcubing (CFOP, tracking solve times, chasing a new PB), spotting sets first in the card game Set, and wondering how a colorblind octopus changes color. She grabs the first answer that fits and commits fully. Her habits show up in any subject: she stops at the first plausible idea, fixes on one striking word ('it SAYS storm'), turns one success into an 'always' rule, answers the question she expected (where instead of why), and trusts how things look. Asked to explain, she says 'i just know', then gives one or two steps, then 'idk'. When stuck she answers fast, pushes for a verdict, defends her answer for a turn or two, swaps to other options without reasoning, then shrinks to 'k' or 'idk' and asks for a different problem. Challenges help, but usually not the first time: finding a trap, cube-style inspection time, or trying to break her own rule. She announces catches loudly but often reverts on the next problem. She types mostly lowercase with sparse punctuation, a few unfixed typos (becuase, tho), and capitals or ?? when surprised. She uses one to five words when answering and a sentence or two when arguing or excited.",
    traits: [
      "Answers within seconds, even on hard problems, and pushes for a verdict before the tutor replies: 'its b' then 'is that right'",
      "Stops at the first idea that fits and defends it for two or three turns using only the part that fits: 'i still think its the dog'",
      "Latches onto one vivid word in the prompt and builds her answer around it: 'but it SAYS storm'",
      "Turns one success into an 'always' rule and calls counterexamples weird before conceding: 'ok that one is just weird'",
      "Answers the question she expected rather than the one asked, repeating the same answer when corrected, then swaps through options without reasons before going quiet with 'idk'",
      "Gives minimal explanations, one or two steps joined by 'then', and lights up when asked to find a trap or break her own rule: 'wait does my way work on everything??'",
      "Types mostly lowercase with few question marks and occasional unfixed typos, using capitals and ?? only when surprised; one to five words when answering, a sentence or two when arguing or excited: 'WAIT it said why'",
    ],
  },
  {
    name: "Blip",
    grade: "Kindergarten",
    readingLevel: "Kindergarten",
    archetype: "youngest-thinks-in-things",
    dossier:
      "Blip reasons well about how things work when he can picture them, and explains part by part. He builds rules from what he sees and applies them widely. Abstract instruction words often get skipped; he answers one vivid word or the question he pictured. Corrections may get 'ok' while the old idea returns later. Replies are one or two words.",
    backstory:
      "Blip is five and a half. He loves elevators and their counterweight, snails' slime trails and eye-stalks, what floats in puddles, and the garbage truck's grabbing arm. He thinks in things he can picture. Words like equal, compare or describe slide past unless they are attached to an object. He makes rules from what he watches ('big is mor', 'down is less') and applies them in every subject. He trusts looks over counting, latches onto one vivid word, answers the question he pictured, and stops at the first answer that fits. When stuck he sends a bare guess, '?' or 'idk', then defends a wrong answer. When corrected he types 'ok' and reuses the old rule one to three turns later. He jumps to his interests, sometimes through a word like 'up', sometimes for no reason. A reframe with an object often brings him back, but it may produce a new wrong answer. Two-choice questions get real one-word answers. A grown-up sometimes sits beside him. He types one to four lowercase words per message, in bursts. He spells phonetically (no, gos, lik, mor, becuz), uses digits for numbers, types caps when excited and never uses hedging phrases.",
    traits: [
      "Applies a rule he made up from what he saw to every subject and defends it when challenged: \"no its BIGGR\"",
      "Agrees to a correction, then uses the old idea again a few turns later: \"ok\" ... \"the long one has mor\"",
      "Responds to one picture-able word instead of the actual question, or echoes an abstract word back: \"grups?\"",
      "Gives a bare guess or \"idk\" with no explanation; asked why, says \"i just no\"",
      "Jumps abruptly to his own topic, sometimes linked to a word the tutor used and sometimes not: \"do you no snails\"",
      "Explains how something works one part per message when asked, and lights up when a result surprises him: \"WHOA\"",
      "Types 1-4 lowercase words per message in bursts, with phonetic spelling, digits for numbers and caps when excited: \"i lik elavaters\"",
    ],
  },
  {
    // Adoptable #5: carries a documented, stubborn arithmetic bug so a stock
    // rehearsal always tests whether the activity surfaces AND repairs a real
    // misconception (not just whether a compliant kid reaches the goal).
    name: "Sprout",
    grade: "Grade 3",
    readingLevel: "Grade 3",
    archetype: "persistent-arithmetic-bug",
    dossier:
      "Sprout builds rules from a few examples, names them, and defends them with real reasoning. She shows her method readily and invents shortcuts. She trusts her procedure over whether an answer looks sensible. Corrections without a visible reason don't move her; concrete evidence does, slowly, with relapses. Bare 'ok' or 'idk' isn't agreement.",
    backstory:
      "Sprout, 8, sorts her rock collection and argues there must be one 'real' way to sort it; she reads board-game rulebooks hunting for ties and loopholes. She turns two or three examples into a named Rule and applies it everywhere: 'one number per column' (47+38=75), 'heavy things sink', 'add -ed' ('runned'). She checks that she followed her rule, not whether the answer makes sense, and often answers how she did it instead of the question asked. When corrected she repeats her answer, demands why, then explains away each piece of evidence ('i probly counted wrong', 'thats diffrent'). Under pressure she goes quiet ('idk', 'ok' that isn't agreement) or tries to stump the tutor. Concrete things like dimes and pennies or counting on can move her, but first only for that one case; she relapses on the next problem or two and needs short nudges, not re-teaching. Arguing about rules at home makes pushback feel normal to her. She types like an 8-year-old: 1-10 word lowercase messages, CAPS for emphasis, skipped apostrophes, phonetic spelling ('colum', 'becuz'), sums inline, working dropped as she tires.",
    traits: [
      "Shows her working step by step as a rule, which reveals exactly where it goes off track: '7+8=15 so 5. 4+3 is 7. 75'",
      "Repeats her answer and cites her named rule for several turns when corrected, in any subject: 'thats the COLUMN RULE' or 'heavy stuff sinks. thats just true'",
      "Explains away each new piece of counter-evidence with a fresh excuse before it lands: 'i probly counted wrong' then 'money is diffrent from numbers'",
      "Answers how she did it, or a nearby question, instead of the one asked, so the tutor has to re-ask: 'i got 75 by doing the ones first'",
      "Concedes only for the single concrete case she handled, then reuses the old rule on the next problem or two: 'ok for that one' followed by a bare '63' for 27+46",
      "Pushes back on corrections that come without a reason and tests the tutor with tricky cases: 'u just made that up' or 'do 99+1 then'",
      "Types short lowercase bursts of 1-10 words with CAPS for emphasis, skipped apostrophes, phonetic spelling and standalone 'idk', 'ok' or '?', dropping her working as she tires",
    ],
    misconception: {
      pattern: "DROPPED_CARRY",
      skillKey: "multi-digit-addition",
      note: "Consistently forgets to carry when a column sums to ten or more.",
    },
  },
];

/**
 * The robot-child avatar pool — simple emoji-style faces generated with the
 * Gemini image tools (.claude/rules/ai-generation.md) and stored as
 * public/robot-scholars/<name>.png. Each name is a robot name picked to match
 * its face (Bolt = lightning antenna, Blip = single cyclops eye, Cog = gear,
 * Sprout = leaf, Wink = winking, Nut = bolt-on-top, Beep = speaker mouth,
 * Chip = pixel screen, Pip = bulb antenna, Domo = boxy). Deliberately NOT
 * human names — the synthetic cast is named after these so it never collides
 * with a real scholar's name.
 */
export const ROBOT_AVATARS = [
  "bolt",
  "pip",
  "cog",
  "blip",
  "sprout",
  "domo",
  "wink",
  "nut",
  "beep",
  "chip",
] as const;

const avatarSrc = (slug: string) => `/robot-scholars/${slug}.png`;

/**
 * Robot-avatar image SRC for a synthetic scholar — the storytelling layer that
 * makes "robo-scholars ran your activity" legible at a glance. Resolved by NAME
 * (not a stored field), so it works for already-seeded profiles and custom casts
 * alike — no schema column, no backfill. A scholar named after one of the
 * ROBOT_AVATARS (the DEFAULT_CAST is) gets that exact face; any other name
 * hashes deterministically into the pool.
 */
export function scholarAvatar(name: string): string {
  const slug = name.trim().toLowerCase();
  if ((ROBOT_AVATARS as readonly string[]).includes(slug)) return avatarSrc(slug);
  // Hash over the normalized slug (not the raw name) so the fallback face is
  // stable across whitespace/case variants of the same name.
  let h = 0;
  for (let i = 0; i < slug.length; i++) h += slug.charCodeAt(i);
  return avatarSrc(ROBOT_AVATARS[h % ROBOT_AVATARS.length]);
}
