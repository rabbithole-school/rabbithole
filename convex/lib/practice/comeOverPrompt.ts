/**
 * "Should an adult come over?" asked about a practice sitting (Andy,
 * 2026-12-10). The chat observer asks the same question about a tutor
 * conversation (prompts.ts section 1e); a yes from either becomes the same
 * come-over page (convex/comeOverAlert.ts).
 *
 * It is asked over the sitting so far, first at the miss that makes three
 * counted misses in a row (SPIRAL_MISS_THRESHOLD), then after every later
 * counted miss in the same sitting, until the first YES. It replaced the
 * three-miss note (`practice_stuck`), which posted 26 times with no reply
 * before it was retired on 2026-12-10.
 *
 * The question is word for word the one two blind judges (Opus 5.5 and
 * Sonnet 5.5) answered on 40 real sittings, and the timeline is the text they
 * read. Keep both as they are: a change to either is a change to what was
 * evaluated.
 *
 * The action (convex/practiceComeOver.ts) and a prompt eval call the same
 * `askPracticeComeOver`, so an eval runs exactly what ships.
 */
import type Anthropic from "@anthropic-ai/sdk";

/** One answer in the sitting, oldest first. */
export type SittingAnswer = {
  /** When the child answered (ms since epoch). */
  at: number;
  /** The skill's key (snake_case); shown with spaces, as the judges read it. */
  skill: string;
  /** The problem as the child saw it. Absent when it was not kept. */
  problem?: string;
  answer:
    | { kind: "typed"; text: string }
    | { kind: "dont_know" }
    | { kind: "manipulative" }
    | { kind: "none" };
  correct: boolean;
};

/** The most answers one read shows: the latest ones, timed from the sitting's start. */
export const PRACTICE_SITTING_MAX_ANSWERS = 120;

const PROBLEM_MAX_CHARS = 300;
const ANSWER_MAX_CHARS = 120;

export const PRACTICE_COME_OVER_SYSTEM = `You are judging a math practice sitting from a small school for gifted children aged roughly 5–12. The timeline gives the minutes since the child's first answer, the skill, the problem, their answer, RIGHT or WRONG, and any "Don't know". Fast math-fact drills are left out. Some problems weren't stored, and answers given on a manipulative aren't shown.

Answer one question as a thoughtful teacher in the room would: during this sitting, should an adult have come over to this child? Should they have stepped in because the child seemed quietly stuck, flailing, guessing, or losing ground on things they could do earlier, rather than making the normal mistakes of working at the edge of what they know? Gifted kids at their edge miss often, and that alone isn't a reason. A child who says "Don't know" has asked for help in their own way. Count that as the child speaking up: the tutor offers help on a Don't-know, and the question here is whether a teacher was needed beyond that.

Answers: YES (an adult should have come over), NO (no adult needed), UNSURE (you can't tell from the timeline). Give a one-sentence reason, and if YES, the rough minute when an adult should have stepped in.`;

/**
 * The reply's shape, held by structured outputs. Sonnet 5.5 and Opus 5.5
 * reject a forced tool call (lib/models.ts), so the schema rides on
 * `output_config.format` instead; the API holds the model to it the same way
 * a strict tool would.
 */
export const PRACTICE_COME_OVER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["reason", "verdict", "minute", "evidence"],
  properties: {
    reason: { type: "string", description: "One sentence." },
    verdict: { type: "string", enum: ["YES", "NO", "UNSURE"] },
    minute: {
      type: "number",
      description:
        "If YES, the rough minute when an adult should have stepped in. Otherwise the minute of the last answer.",
    },
    evidence: {
      type: "string",
      description:
        "If YES, one line for the teacher's page: how long, on what, and the answers that show it, such as \"nine minutes on regrouping subtraction, five wrong in a row, and 404 given twice for 512 − 128\". About the work, never the child. Empty otherwise.",
    },
  },
} as const;

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

function answerText(answer: SittingAnswer["answer"]): string {
  switch (answer.kind) {
    case "dont_know":
      return "Don't know";
    case "manipulative":
      return "(answered on a manipulative; its state is not shown)";
    case "none":
      return "(no typed answer recorded)";
    case "typed":
      return oneLine(answer.text, ANSWER_MAX_CHARS) || "(no typed answer recorded)";
  }
}

function minutesSince(at: number, startedAt: number): number {
  return Math.max(0, at - startedAt) / 60_000;
}

/**
 * The sitting as the judges read it: one line per answer, timed from the
 * child's first answer. `answers` is oldest first; only the latest
 * PRACTICE_SITTING_MAX_ANSWERS are listed.
 */
export function buildPracticeComeOverUserMessage(
  answers: readonly SittingAnswer[],
): string {
  if (answers.length === 0) return "Practice sitting. 0 answers over 0.0 minutes.";
  const startedAt = answers[0].at;
  const shown = answers.slice(-PRACTICE_SITTING_MAX_ANSWERS);
  const total = minutesSince(answers[answers.length - 1].at, startedAt);
  return [
    `Practice sitting. ${answers.length} answers over ${total.toFixed(1)} minutes.`,
    "Math practice by one child. Fast math fact drills are left out. Times are minutes since the child's first answer here.",
    ...(shown.length < answers.length
      ? [`Only the latest ${shown.length} answers are listed.`]
      : []),
    "",
    ...shown.map(
      (a) =>
        `+${minutesSince(a.at, startedAt).toFixed(1).padStart(5)} min | skill: ${oneLine(a.skill.replace(/_/g, " "), 120)} | problem: ${
          a.problem?.trim() ? oneLine(a.problem, PROBLEM_MAX_CHARS) : "(problem text not stored)"
        } | answer: ${answerText(a.answer)} | ${a.correct ? "RIGHT" : "WRONG"}`,
    ),
  ].join("\n");
}

export type PracticeComeOverVerdict = {
  verdict: "yes" | "no" | "unsure";
  reason: string;
  /** For a yes, the line the page carries. */
  evidence: string;
  minute: number;
};

/** The structured reply, or null when it can't be read (then nothing pages). */
export function parsePracticeComeOver(text: string | null | undefined): PracticeComeOverVerdict | null {
  if (!text) return null;
  let raw: { verdict?: unknown; reason?: unknown; evidence?: unknown; minute?: unknown };
  try {
    raw = JSON.parse(text) as typeof raw;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const verdict =
    raw.verdict === "YES" ? "yes" : raw.verdict === "NO" ? "no" : raw.verdict === "UNSURE" ? "unsure" : null;
  if (!verdict) return null;
  const reason = typeof raw.reason === "string" ? oneLine(raw.reason, 400) : "";
  const evidence = typeof raw.evidence === "string" ? oneLine(raw.evidence, 400) : "";
  const minute =
    typeof raw.minute === "number" && Number.isFinite(raw.minute) && raw.minute >= 0 ? raw.minute : 0;
  // A yes with nothing to show the teacher can't page.
  if (verdict === "yes" && !evidence && !reason) return null;
  return { verdict, reason, evidence: evidence || reason, minute };
}

/** Ask the question once. A null verdict means the reply couldn't be read, and nothing pages. */
export async function askPracticeComeOver(
  anthropic: Pick<Anthropic, "messages">,
  answers: readonly SittingAnswer[],
  model: string,
): Promise<{ verdict: PracticeComeOverVerdict | null; usage?: Anthropic.Messages.Usage }> {
  const response = await anthropic.messages.create({
    model,
    // Thinking is always on for the 5.5 models and bills against this cap.
    max_tokens: 16000,
    output_config: {
      effort: "high",
      format: { type: "json_schema", schema: PRACTICE_COME_OVER_SCHEMA },
    },
    system: PRACTICE_COME_OVER_SYSTEM,
    messages: [{ role: "user", content: buildPracticeComeOverUserMessage(answers) }],
  });
  if (response.stop_reason === "refusal") return { verdict: null, usage: response.usage };
  const block = response.content.find((item) => item.type === "text");
  return {
    verdict: parsePracticeComeOver((block as { text?: string } | undefined)?.text),
    usage: response.usage,
  };
}
