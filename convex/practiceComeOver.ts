/**
 * "Should an adult come over?" asked about a practice sitting (Andy,
 * 2026-12-10). A yes becomes the same come-over page a tutor chat raises
 * (convex/comeOverAlert.ts).
 *
 * When it is asked: once a sitting has had three counted misses in a row,
 * after that miss and after every later counted miss in the same sitting (a
 * WRONG or a "Don't know"), until the first YES. After a YES nothing more is
 * asked that sitting.
 *
 * - A sitting is the child's counted practice answers (review, frontier and
 *   confirmation lanes; no retries, no teacher, replay or Quick Facts
 *   submissions: `isBreakerCountedAttempt`), walked back from the current one
 *   until a gap of more than 30 minutes. A right answer in those lanes that
 *   doesn't count (Quick Facts, say) still ends a run of misses, as it did for
 *   the retired three-miss trigger (`breakerMissStreakAttempts`).
 * - The asks are paced: at most one per 2 minutes and 20 per sitting (the
 *   eval's busiest sitting took 18). A miss inside the 2 minutes asks nothing;
 *   the next miss after them asks about the whole sitting so far. The pace is
 *   read from the sitting's own rows (`practiceAttempts.comeOverAskedAt`).
 * - `submitAnswer` schedules `ask` after a counted miss, so the child's answer
 *   never waits on the model. `ask` decides from the attempt log whether this
 *   miss is one to ask after, so the trigger in practiceSkills.ts stays one
 *   call.
 * - The YES of a sitting is its page: the page's dedup key names the sitting
 *   by its oldest counted answer, and an alert under that key (posted, or
 *   recorded out of school hours) means the sitting already had its yes.
 *
 * It replaced the three-miss note (`practice_stuck`), retired the same day.
 * Agreement with a blind Opus judge on the 39 real sittings it decided:
 * 77–79% for this design on Opus 5.5, against 72–74% for one ask at the third
 * miss. The PR that added this file carries the full eval record.
 */
import { v } from "convex/values";
import { internalAction, internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  comeOverPracticeDedupKey,
  comeOverPracticeOffHoursDedupKey,
  raiseComeOverAlert,
} from "./comeOverAlert";
import { requireAnthropicApiKey } from "./lib/anthropic";
import { MODELS } from "./lib/models";
import {
  askPracticeComeOver,
  type SittingAnswer,
} from "./lib/practice/comeOverPrompt";
import {
  isBreakerCountedAttempt,
  isBreakerLaneAttempt,
  SPIRAL_GAP_MS,
  SPIRAL_MISS_THRESHOLD,
} from "./lib/practice/spiralBreaker";
import { ROLES } from "./lib/roles";
import { scholarInstitutionId } from "./lib/scholarEnrollment";
import { recordAnthropicUsage } from "./usage";

/** The model that answers. Neither 5.5 model takes a forced tool call, so the
 *  answer comes back through a structured-output schema. */
export const PRACTICE_COME_OVER_MODEL = MODELS.OPUS_5_5;

/**
 * How many attempt rows one read walks back through. A sitting this long
 * with no 30-minute gap would be hours of unbroken practice. If the read
 * reaches this many rows without finding the sitting's start, it asks
 * nothing: the oldest row it reached would name a different sitting on every
 * read, and the one-page-per-sitting rule would stop holding.
 */
export const SITTING_SCAN_LIMIT = 400;

/** At most one ask per this long in a sitting. */
export const ASK_SPACING_MS = 2 * 60_000;

/** At most this many asks per sitting. The eval's busiest sitting took 18. */
export const MAX_ASKS_PER_SITTING = 20;

type AttemptRow = Pick<
  Doc<"practiceAttempts">,
  | "_id"
  | "correct"
  | "lane"
  | "retry"
  | "breakerEligible"
  | "createdAt"
  | "_creationTime"
  | "comeOverAskedAt"
>;

function answeredAt(row: Pick<AttemptRow, "createdAt" | "_creationTime">): number {
  return row.createdAt ?? row._creationTime;
}

export type Sitting<T> = {
  /** The counted answers, oldest first: what the model reads. */
  answers: T[];
  /**
   * What decides when to ask, oldest first: the counted answers, plus each
   * right answer in a counted lane that doesn't count, which ends a run.
   */
  run: T[];
  /** Whether the walk found the sitting's start (a gap of over 30 minutes). */
  startFound: boolean;
};

/**
 * The sitting a miss belongs to: the counted answers from `triggerId` back to
 * the first gap of more than 30 minutes between counted answers.
 * `newestFirst` is the scholar's attempt log read newest first, ending at or
 * after the trigger. Null when the trigger isn't in it or doesn't count.
 */
export function sittingOf<T extends AttemptRow>(
  newestFirst: readonly T[],
  triggerId: Id<"practiceAttempts">,
): Sitting<T> | null {
  const start = newestFirst.findIndex((row) => row._id === triggerId);
  if (start < 0 || !isBreakerCountedAttempt(newestFirst[start])) return null;
  const answers: T[] = [];
  const run: T[] = [];
  let newerAt: number | undefined;
  let startFound = false;
  for (const row of newestFirst.slice(start)) {
    if (!isBreakerLaneAttempt(row)) continue;
    if (!isBreakerCountedAttempt(row)) {
      // A right answer that doesn't count still ends a run of misses; a miss
      // that doesn't count is passed over. Neither reaches the model.
      if (row.correct) run.push(row);
      continue;
    }
    const at = answeredAt(row);
    if (newerAt !== undefined && newerAt - at > SPIRAL_GAP_MS) {
      startFound = true;
      break;
    }
    answers.push(row);
    run.push(row);
    newerAt = at;
  }
  return { answers: answers.reverse(), run: run.reverse(), startFound };
}

/**
 * Whether the pace allows another ask in this sitting at `now`: fewer than
 * MAX_ASKS_PER_SITTING so far, and none in the last ASK_SPACING_MS.
 */
export function paceAllowsAsk(
  answers: readonly Pick<AttemptRow, "comeOverAskedAt">[],
  now: number,
): boolean {
  const asked = answers.flatMap((a) =>
    a.comeOverAskedAt === undefined ? [] : [a.comeOverAskedAt],
  );
  if (asked.length >= MAX_ASKS_PER_SITTING) return false;
  return asked.every((at) => now - at >= ASK_SPACING_MS);
}

/**
 * Whether to ask after the run's last answer: it is a miss, and the run has
 * had three misses in a row by then (that miss included).
 */
export function askAfterLastAnswer(sitting: readonly { correct: boolean }[]): boolean {
  const last = sitting[sitting.length - 1];
  if (!last || last.correct) return false;
  let run = 0;
  for (const answer of sitting) {
    run = answer.correct ? 0 : run + 1;
    if (run >= SPIRAL_MISS_THRESHOLD) return true;
  }
  return false;
}

/** A typed answer that is a manipulative's JSON state, as the eval read it. */
function looksLikeManipulativeState(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}

type SittingToAsk = {
  firstAttemptId: Id<"practiceAttempts">;
  answeredAt: number;
  institutionId: Id<"institutions"> | null;
  answers: SittingAnswer[];
};

const sittingAnswerValidator = v.object({
  at: v.number(),
  skill: v.string(),
  problem: v.optional(v.string()),
  answer: v.union(
    v.object({ kind: v.literal("typed"), text: v.string() }),
    v.object({ kind: v.literal("dont_know") }),
    v.object({ kind: v.literal("manipulative") }),
    v.object({ kind: v.literal("none") }),
  ),
  correct: v.boolean(),
});

/**
 * Claim the ask after `attemptId`: return the sitting rendered as the judges
 * read it, and stamp `comeOverAskedAt` on the miss, in one transaction so two
 * misses a moment apart can't both claim. Null when this miss is not one to
 * ask after: it doesn't count, the sitting hasn't had three misses in a row,
 * the read couldn't find the sitting's start, the sitting already had its
 * yes, or the pace says wait.
 */
export const claimAsk = internalMutation({
  args: { scholarId: v.id("users"), attemptId: v.id("practiceAttempts") },
  returns: v.union(
    v.null(),
    v.object({
      firstAttemptId: v.id("practiceAttempts"),
      answeredAt: v.number(),
      institutionId: v.union(v.id("institutions"), v.null()),
      answers: v.array(sittingAnswerValidator),
    }),
  ),
  handler: async (ctx, args): Promise<SittingToAsk | null> => {
    const trigger = await ctx.db.get(args.attemptId);
    if (
      !trigger ||
      trigger.scholarId !== args.scholarId ||
      trigger.correct ||
      trigger.comeOverAskedAt !== undefined
    ) {
      return null;
    }
    const triggerAt = answeredAt(trigger);
    const rows = await ctx.db
      .query("practiceAttempts")
      .withIndex("by_scholar_createdAt", (q) =>
        q.eq("scholarId", args.scholarId).lte("createdAt", triggerAt),
      )
      .order("desc")
      .take(SITTING_SCAN_LIMIT);
    const found = sittingOf(rows, trigger._id);
    if (!found || !askAfterLastAnswer(found.run)) return null;
    if (!found.startFound && rows.length >= SITTING_SCAN_LIMIT) return null;
    const sitting = found.answers;

    const first = sitting[0];
    for (const dedupKey of [
      comeOverPracticeDedupKey(first._id),
      comeOverPracticeOffHoursDedupKey(first._id),
    ]) {
      const yes = await ctx.db
        .query("alerts")
        .withIndex("by_dedup", (q) => q.eq("dedupKey", dedupKey))
        .first();
      if (yes) return null;
    }

    const now = Date.now();
    if (!paceAllowsAsk(sitting, now)) return null;
    await ctx.db.patch(trigger._id, { comeOverAskedAt: now });

    const itemStems = new Map<string, string>();
    for (const row of sitting) {
      if (row.stemSnapshot || !row.itemId?.startsWith("gen#") || itemStems.has(row.itemId)) continue;
      const itemId = ctx.db.normalizeId("practiceItems", row.itemId.slice(4));
      const item = itemId ? await ctx.db.get(itemId) : null;
      if (item?.stem) itemStems.set(row.itemId, item.stem);
    }
    const answers: SittingAnswer[] = sitting.map((row) => {
      const problem = row.stemSnapshot ?? (row.itemId ? itemStems.get(row.itemId) : undefined);
      return {
        at: answeredAt(row),
        skill: row.nodeKey,
        ...(problem ? { problem } : {}),
        answer:
          row.explanationReason === "dont_know"
            ? { kind: "dont_know" as const }
            : row.answerText === undefined
              ? { kind: "none" as const }
              : looksLikeManipulativeState(row.answerText)
                ? { kind: "manipulative" as const }
                : { kind: "typed" as const, text: row.answerText },
        correct: row.correct,
      };
    });
    return {
      firstAttemptId: first._id,
      answeredAt: triggerAt,
      institutionId: (await scholarInstitutionId(ctx, args.scholarId)) ?? null,
      answers,
    };
  },
});

/** A yes: the come-over page for the sitting, through the shared path. */
export const page = internalMutation({
  args: {
    scholarId: v.id("users"),
    firstAttemptId: v.id("practiceAttempts"),
    answeredAt: v.number(),
    evidence: v.string(),
  },
  returns: v.union(
    v.literal("posted"),
    v.literal("already_posted"),
    v.literal("recorded"),
    v.literal("skipped"),
    v.literal("failed"),
  ),
  handler: (ctx, args) =>
    raiseComeOverAlert(ctx, {
      practice: {
        scholarId: args.scholarId,
        firstAttemptId: args.firstAttemptId,
        answeredAt: args.answeredAt,
      },
      evidence: args.evidence,
    }),
});

/**
 * Scheduled by `submitAnswer` after a counted miss. Asks only when this miss
 * is one to ask after; NO, UNSURE and an unreadable answer post nothing.
 */
export const ask = internalAction({
  args: { scholarId: v.id("users"), attemptId: v.id("practiceAttempts") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const sitting = await ctx.runMutation(internal.practiceComeOver.claimAsk, args);
    if (!sitting) return null;
    let result: Awaited<ReturnType<typeof askPracticeComeOver>>;
    try {
      const { default: Anthropic } = await import("@anthropic-ai/sdk");
      const anthropic = new Anthropic({ apiKey: requireAnthropicApiKey() });
      result = await askPracticeComeOver(anthropic, sitting.answers, PRACTICE_COME_OVER_MODEL);
    } catch (error) {
      console.error("[practiceComeOver] the question failed; nothing pages:", error);
      return null;
    }
    await recordAnthropicUsage(ctx, {
      source: "practice-come-over",
      role: ROLES.TEACHER,
      model: PRACTICE_COME_OVER_MODEL,
      usage: result.usage,
      institutionId: sitting.institutionId,
    });
    const verdict = result.verdict;
    if (verdict?.verdict !== "yes") return null;
    await ctx.runMutation(internal.practiceComeOver.page, {
      scholarId: args.scholarId,
      firstAttemptId: sitting.firstAttemptId,
      answeredAt: sitting.answeredAt,
      evidence: verdict.evidence,
    });
    return null;
  },
});
