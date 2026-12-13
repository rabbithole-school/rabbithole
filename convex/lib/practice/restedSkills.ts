/**
 * Resting a skill that is not landing (founder decision, 2026-11).
 *
 * A skill rests for the rest of the sitting when BOTH hold:
 *  - the weekly classifier calls it `persistent` over the last 14 days
 *    (`persistentTopics`, lib/practice/weeklyMathTopics.ts), and
 *  - the scholar missed it in the CURRENT sitting, counting a miss the way the
 *    three-miss step-in counts one (`isBreakerCountedAttempt`: a review,
 *    frontier or confirmation answer, not a grade-only retry, not a contained
 *    operation).
 *
 * Why: each miss shrinks the skill's half-life, so the scheduler ranks it first
 * as the most-decayed due review and re-serves it in the same sitting, where it
 * is usually missed again. The rest ends by construction at the next sitting
 * gap (SPIRAL_GAP_MS), so it can never starve a skill. practiceSession applies
 * it through the scheduler's `excludedSkillKeys`. Pure.
 *
 * A skill whose next-sitting opener (below) finished in this sitting rests
 * too, whether its fresh problem was right or wrong.
 */

import { isBreakerCountedAttempt, SPIRAL_GAP_MS } from "./spiralBreaker";
import {
  indexedAttempts,
  PERSISTENT_TOPIC_WINDOW_MS,
  persistentTopics,
  type WeeklyMathTopicAttempt,
} from "./weeklyMathTopics";

/** How far back the rest looks: the window `persistentTopics` classifies. */
export const REST_LOOKBACK_MS = PERSISTENT_TOPIC_WINDOW_MS;

/**
 * An opener's lifecycle lives on its trigger miss, and every reader loads rows
 * by that miss's `createdAt` over REST_LOOKBACK_MS. So an opener starts (or
 * resumes) only on a miss from the last half of the window: its row then
 * stays readable for at least another seven days, far longer than any sitting,
 * and an opener can never fall out of the window while it runs. The classifier
 * calls a skill persistent only on misses in that same newer half ("this
 * week"), so the margin never leaves a persistent skill without a trigger.
 */
export const OPENER_TRIGGER_MAX_AGE_MS = REST_LOOKBACK_MS / 2;

/**
 * The attempts of the sitting in progress at `now`: those after the last gap
 * longer than SPIRAL_GAP_MS, oldest first (retry rows excluded, as everywhere
 * sittings are counted). Empty when the newest attempt is more than
 * SPIRAL_GAP_MS old — that sitting is over.
 */
export function currentSitting<T extends WeeklyMathTopicAttempt>(
  attempts: readonly T[],
  now: number,
): T[] {
  const indexed = indexedAttempts(attempts, now - REST_LOOKBACK_MS, now);
  const newest = indexed.at(-1);
  if (!newest || now - newest.attempt.createdAt > SPIRAL_GAP_MS) return [];
  return indexed
    .filter(({ sitting }) => sitting === newest.sitting)
    .map(({ attempt }) => attempt as unknown as T);
}

/** Node keys resting at `now`. Empty when nothing is resting. */
export function restedSkillKeys(
  attempts: readonly WeeklyMathTopicAttempt[],
  now: number,
): Set<string> {
  return persistentPlan(attempts, now).rested;
}

// ── The next-sitting opener ────────────────────────────────────────────────
//
// A persistent skill opens a LATER sitting with a walk through the problem
// that tripped it: the existing step-in machinery (worked step if the item has
// one, then the tutor, then one fresh problem) runs on an earlier sitting's
// miss, recorded on that miss as `breakerLifecycle.entry: "persistent"`
// (schema.ts). One opener per sitting. After it runs (fresh problem graded, or
// stopped) the skill rests for the rest of that sitting. practiceSession hands
// the opener out (`opener` sidecar) and recordBreakerRecoveryLifecycle writes
// its lifecycle lazily on the first event, both from this plan.

type PlanLifecycle = NonNullable<WeeklyMathTopicAttempt["breakerLifecycle"]>;

/** An attempt row as the plan reads it: the weekly classifier's fields + id. */
export type PersistentPlanAttempt = WeeklyMathTopicAttempt & { _id: string };

/**
 * - `pending`: no opener yet on this node in the window.
 * - `in_progress`: an opener started; no fresh result and not stopped.
 * - `done`: its fresh problem was graded, or it was stopped.
 */
export type OpenerStatus = "pending" | "in_progress" | "done";

export interface PersistentNodePlan {
  domain: string;
  nodeKey: string;
  /** Resting for the rest of the current sitting. */
  rested: boolean;
  opener: {
    status: OpenerStatus;
    /** pending: the miss the opener would start on; otherwise the opener's trigger. */
    triggerAttemptId?: string;
  };
  /** Pending, but no counted miss on the node is one the tutor can talk through. */
  openerImpossible: boolean;
}

export interface OpenerCandidate {
  domain: string;
  nodeKey: string;
  triggerAttemptId: string;
  status: "pending" | "in_progress";
}

export interface PersistentPlan {
  /** Every persistent topic, in the classifier's order. */
  nodes: PersistentNodePlan[];
  /** Node keys resting at `now` (persistent topics and finished openers alike). */
  rested: Set<string>;
  /**
   * The openers that may run now, best first: a resumable one before a new
   * one. Empty once an opener has finished this sitting (one per sitting) and
   * for any node already attempted this sitting. The caller takes the first
   * one its run can serve.
   */
  candidates: OpenerCandidate[];
}

function isPersistentLifecycle(
  lifecycle: PlanLifecycle | undefined,
): lifecycle is PlanLifecycle & { entry: "persistent" } {
  return lifecycle?.version === 2 && lifecycle.entry === "persistent";
}

function openerStatus(lifecycle: PlanLifecycle): Exclude<OpenerStatus, "pending"> {
  return lifecycle.freshResult !== undefined || lifecycle.stoppedAt !== undefined
    ? "done"
    : "in_progress";
}

/** Every moment an opener lifecycle records, for sitting boundaries. */
function openerActivity(lifecycle: PlanLifecycle): number[] {
  return [
    lifecycle.triggeredAt,
    lifecycle.repairShownAt,
    lifecycle.repairUnavailableAt,
    lifecycle.repairStartedAt,
    lifecycle.repairCompletedAt,
    lifecycle.coachEscalatedAt,
    lifecycle.easyExitedAt,
    lifecycle.stoppedAt,
    lifecycle.freshIssuedAt,
    lifecycle.freshResult?.completedAt,
  ].filter((at): at is number => typeof at === "number" && Number.isFinite(at));
}

/**
 * When the sitting in progress at `now` began, counting an opener's own
 * events as activity (a worked step or a tutor chat writes no attempt row),
 * or undefined when nothing happened in the last SPIRAL_GAP_MS — the next
 * serve starts a new sitting.
 */
function sittingStartedAt(
  attempts: readonly WeeklyMathTopicAttempt[],
  openers: readonly PlanLifecycle[],
  now: number,
): number | undefined {
  const since = now - REST_LOOKBACK_MS;
  const times = [
    ...indexedAttempts(attempts, since, now).map(({ attempt }) => attempt.createdAt),
    ...openers.flatMap(openerActivity).filter((at) => at >= since && at <= now),
  ].sort((a, b) => b - a);
  const newest = times[0];
  if (newest === undefined || now - newest > SPIRAL_GAP_MS) return undefined;
  let start = newest;
  for (const at of times) {
    if (start - at > SPIRAL_GAP_MS) break;
    start = at;
  }
  return start;
}

/**
 * The rest and the opener for every persistent skill at `now`. Pure.
 * `canTalkThrough(itemId)` says whether the tutor can be handed an item (a
 * template item, or a manipulative); a stored word problem cannot.
 */
export function persistentPlan(
  attempts: readonly WeeklyMathTopicAttempt[],
  now: number,
  canTalkThrough: (itemId: string) => boolean = () => true,
): PersistentPlan {
  const rows = attempts as readonly PersistentPlanAttempt[];
  const windowed = indexedAttempts(rows, now - REST_LOOKBACK_MS, now).map(
    ({ attempt }) => attempt as unknown as PersistentPlanAttempt,
  );
  const topics = persistentTopics(rows, now);

  // The newest opener lifecycle per node. It lives on an EARLIER sitting's
  // miss, so look at every row in the window, not just this sitting's.
  const openerByNode = new Map<string, PersistentPlanAttempt & { breakerLifecycle: PlanLifecycle }>();
  for (const row of windowed) {
    if (!isPersistentLifecycle(row.breakerLifecycle)) continue;
    const prior = openerByNode.get(row.nodeKey);
    if (!prior || prior.breakerLifecycle.triggeredAt < row.breakerLifecycle.triggeredAt) {
      openerByNode.set(row.nodeKey, row as PersistentPlanAttempt & { breakerLifecycle: PlanLifecycle });
    }
  }
  const openers = [...openerByNode.values()];
  const startedAt = sittingStartedAt(
    rows,
    openers.map((row) => row.breakerLifecycle),
    now,
  );
  const inSitting = (at: number | undefined) =>
    startedAt !== undefined && at !== undefined && at >= startedAt;
  const attemptedThisSitting = new Set(
    windowed.filter((row) => inSitting(row.createdAt)).map((row) => row.nodeKey),
  );

  // The rest: a persistent skill missed this sitting (counted the way the
  // step-in counts a miss), or one whose opener finished this sitting.
  const rested = new Set<string>();
  // ONE sitting boundary for the rest and the opener alike: the opener's own
  // events keep a sitting alive, so a miss earlier in that sitting still
  // rests its skill. With no opener events this is exactly `currentSitting`.
  const missed = windowed.filter(
    (attempt) =>
      inSitting(attempt.createdAt) &&
      !attempt.correct &&
      isBreakerCountedAttempt(attempt),
  );
  for (const topic of topics) {
    if (
      missed.some(
        (attempt) =>
          attempt.domain === topic.domain && attempt.nodeKey === topic.nodeKey,
      )
    ) {
      // Keyed by nodeKey alone: node keys are globally unique across domains
      // (validateCombinedGraph, lib/practice/graphValidation.ts).
      rested.add(topic.nodeKey);
    }
  }
  for (const row of openers) {
    if (
      openerStatus(row.breakerLifecycle) === "done" &&
      inSitting(Math.max(...openerActivity(row.breakerLifecycle)))
    ) {
      rested.add(row.nodeKey);
    }
  }

  const nodes: PersistentNodePlan[] = topics.map((topic) => {
    const opener = openerByNode.get(topic.nodeKey);
    if (opener) {
      return {
        domain: topic.domain,
        nodeKey: topic.nodeKey,
        rested: rested.has(topic.nodeKey),
        opener: {
          status: openerStatus(opener.breakerLifecycle),
          triggerAttemptId: opener._id,
        },
        openerImpossible: false,
      };
    }
    // The newest counted miss on the node that no lifecycle owns and that the
    // tutor can talk through.
    const trigger = windowed
      .filter(
        (row) =>
          row.domain === topic.domain &&
          row.nodeKey === topic.nodeKey &&
          !row.correct &&
          isBreakerCountedAttempt(row) &&
          row.breakerLifecycle === undefined &&
          (row.createdAt ?? 0) >= now - OPENER_TRIGGER_MAX_AGE_MS &&
          typeof row.itemId === "string" &&
          canTalkThrough(row.itemId),
      )
      .at(-1);
    return {
      domain: topic.domain,
      nodeKey: topic.nodeKey,
      rested: rested.has(topic.nodeKey),
      opener: {
        status: "pending",
        ...(trigger ? { triggerAttemptId: trigger._id } : {}),
      },
      openerImpossible: trigger === undefined,
    };
  });

  // One opener per sitting: once one has started this sitting it is the only
  // candidate while it runs, and none is offered after it finishes.
  // An opener belongs to this sitting once anything happened on it here: a
  // resumed opener (started in an earlier sitting) takes this sitting's slot
  // on its first event, and once it finishes no other opener is offered.
  const startedThisSitting = openers.filter((row) =>
    openerActivity(row.breakerLifecycle).some((at) => inSitting(at)),
  );
  let candidates: OpenerCandidate[];
  if (startedThisSitting.length > 0) {
    candidates = startedThisSitting
      .filter(
        (row) =>
          openerStatus(row.breakerLifecycle) === "in_progress" &&
          !attemptedThisSitting.has(row.nodeKey),
      )
      .map((row) => ({
        domain: row.domain ?? "",
        nodeKey: row.nodeKey,
        triggerAttemptId: row._id,
        status: "in_progress" as const,
      }));
  } else {
    const youngEnough = (attemptId: string) =>
      (windowed.find((row) => row._id === attemptId)?.createdAt ?? 0) >=
      now - OPENER_TRIGGER_MAX_AGE_MS;
    const open = nodes.filter(
      (node) =>
        node.opener.triggerAttemptId !== undefined &&
        node.opener.status !== "done" &&
        !attemptedThisSitting.has(node.nodeKey) &&
        // A resumed opener on an older miss could leave the window mid-way.
        youngEnough(node.opener.triggerAttemptId),
    );
    candidates = [
      ...open.filter((node) => node.opener.status === "in_progress"),
      ...open.filter((node) => node.opener.status === "pending"),
    ].map((node) => ({
      domain: node.domain,
      nodeKey: node.nodeKey,
      triggerAttemptId: node.opener.triggerAttemptId!,
      status: node.opener.status as "pending" | "in_progress",
    }));
  }
  return { nodes, rested, candidates };
}

/**
 * The stored (`gen#`) item ids an opener could start on, newest first per
 * node and at most `perNode` per node: the caller resolves which of them are
 * manipulatives (talkable) before calling `persistentPlan`. Template ids need
 * no read and are left out.
 */
export function openerStoredItemIds(
  attempts: readonly WeeklyMathTopicAttempt[],
  now: number,
  perNode = 5,
): string[] {
  const windowed = indexedAttempts(attempts, now - REST_LOOKBACK_MS, now).map(
    ({ attempt }) => attempt,
  );
  const ids = new Set<string>();
  for (const topic of persistentTopics(attempts, now)) {
    const stored = windowed
      .filter(
        (row) =>
          row.domain === topic.domain &&
          row.nodeKey === topic.nodeKey &&
          !row.correct &&
          isBreakerCountedAttempt(row) &&
          row.breakerLifecycle === undefined &&
          row.itemId?.startsWith("gen#") === true,
      )
      .map((row) => row.itemId!)
      .reverse();
    for (const id of [...new Set(stored)].slice(0, perNode)) ids.add(id);
  }
  return [...ids];
}
