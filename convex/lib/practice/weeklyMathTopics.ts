import {
  isBreakerCountedAttempt,
  isBreakerLaneAttempt,
  isPersistentEntry,
  SPIRAL_GAP_MS,
} from "./spiralBreaker";

export const WEEKLY_TOPIC_MIN_MISSES = 2;
/**
 * The two cutoffs below were checked against four weeks of #math posts
 * (W44–W47 2026): 1 of 17 topics that ended the week settled was back the next
 * week, against 3 of 10 persistent ones. First guesses checked only against
 * recurrence, not against learning; revisit with a teacher's read.
 */
export const WEEKLY_PERSISTENT_MIN_SITTINGS = 3;
/** Under this share of misses, the misses are slips inside mostly correct work. */
export const WEEKLY_SETTLED_MAX_MISS_SHARE = 0.2;
/** The window `persistentTopics` classifies over: this week plus last week. */
export const PERSISTENT_TOPIC_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * - `persistent`: still missing at the end of the week, and it also came up the
 *   week before, ran across 3+ sittings, was missed three times in a row in one
 *   sitting under the live streak's rules (`sameSittingRunCount`), or carries a
 *   recorded step-in (`breakerCount`; a step-in row is never double counted).
 *   A recorded step-in whose fresh problem came back right closes the topic.
 * - `watching`: still missing, but new and in only 1–2 sittings.
 * - `notYet`: every miss was "I haven't learned this yet" or a blank answer, so
 *   there is no wrong idea to name. Persistent only when it recurs a week later.
 * - `settled`: ended the week correct, or misses were a small share of the work.
 */
export type WeeklyMathTopicTier = "persistent" | "watching" | "notYet" | "settled";
export type WeeklyMathSupportOutcome =
  | "triggered"
  | "repair_started"
  | "repair_completed"
  | "coach_escalated"
  | "easy_exited"
  | "fresh_correct"
  | "fresh_missed";

export interface WeeklyMathTopicAttempt {
  domain?: string;
  nodeKey: string;
  itemId?: string;
  correct: boolean;
  retry?: boolean;
  /** The server showed answer-producing help (worked steps) on this attempt. */
  scaffolded?: boolean;
  breakerEligible?: boolean;
  lane?: string;
  createdAt?: number;
  breaker?: {
    streak?: number;
    offer?: "accepted" | "declined";
    recovery?: "won" | "missed" | "none" | "skipped";
  };
  breakerLifecycle?: {
    version: 2;
    /** "persistent": the next-sitting opener, not a three-miss step-in. */
    entry?: "persistent";
    triggerNodeKey: string;
    triggeredAt: number;
    repairShownAt?: number;
    repairUnavailableAt?: number;
    repairStartedAt?: number;
    repairCompletedAt?: number;
    coachEscalatedAt?: number;
    easyExitedAt?: number;
    stoppedAt?: number;
    freshItemId?: string;
    freshIssuedAt?: number;
    freshResult?: {
      attemptId: string;
      itemId: string;
      correct: boolean;
      completedAt: number;
    };
  };
  stemSnapshot?: string;
  answerText?: string;
  expectedAnswer?: string;
  explanationReason?: string;
}

export interface WeeklyMathMissExample {
  stem: string;
  learnerAnswer?: string;
  expectedAnswer?: string;
  isDontKnow: boolean;
}

export interface WeeklyMathTopicEvidence {
  domain: string;
  nodeKey: string;
  tier: WeeklyMathTopicTier;
  attemptCount: number;
  missCount: number;
  correctCount: number;
  missSittingCount: number;
  dayCount: number;
  dayLabels: string[];
  firstAt: number;
  lastAt: number;
  latestAttemptCorrect: boolean;
  trailingCorrectCount: number;
  /** Recorded three-miss step-ins on this topic (history since 2026-11-22,
   *  when the step-in stopped opening). The "stepped in" copy reads only this. */
  breakerCount: number;
  /** Runs of three counted misses in a row on this topic inside one sitting,
   *  read from the attempt log whether or not a step-in was recorded. */
  sameSittingRunCount: number;
  /** The same skill had a topic in the previous week's window. */
  recurred: boolean;
  /** Every miss was "I haven't learned this yet" or a blank answer. */
  notAttempted: boolean;
  supportOutcome?: WeeklyMathSupportOutcome;
  missExamples: WeeklyMathMissExample[];
}

export type IndexedAttempt = {
  attempt: WeeklyMathTopicAttempt & { domain: string; createdAt: number };
  sitting: number;
};

const HONOLULU_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "Pacific/Honolulu",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const HONOLULU_WEEKDAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "Pacific/Honolulu",
  weekday: "long",
});

export function topicKey(domain: string, nodeKey: string): string {
  return `${domain}\u0000${nodeKey}`;
}

/** "I haven't learned this yet", or an answer left empty. */
function isNotAttempted(attempt: WeeklyMathTopicAttempt): boolean {
  return (
    attempt.explanationReason === "dont_know" ||
    (attempt.answerText !== undefined && attempt.answerText.trim() === "")
  );
}

function dayKey(timestamp: number): string {
  return HONOLULU_DAY.format(timestamp);
}

function dayLabel(timestamp: number): string {
  return HONOLULU_WEEKDAY.format(timestamp);
}

/**
 * Non-retry attempts inside [since, now], oldest first, each tagged with its
 * sitting (a new sitting starts after a gap longer than SPIRAL_GAP_MS). The
 * resting skills and next-sitting opener (lib/practice/restedSkills.ts) read
 * sittings through this so "a later sitting" means the same thing in both
 * places.
 */
export function indexedAttempts(
  attempts: readonly WeeklyMathTopicAttempt[],
  since: number,
  now: number,
): IndexedAttempt[] {
  const chronological = attempts
    .filter(
      (
        attempt,
      ): attempt is WeeklyMathTopicAttempt & {
        domain: string;
        createdAt: number;
      } =>
        attempt.retry !== true &&
        typeof attempt.domain === "string" &&
        typeof attempt.createdAt === "number" &&
        Number.isFinite(attempt.createdAt) &&
        attempt.createdAt >= since &&
        attempt.createdAt <= now,
    )
    .sort(
      (a, b) =>
        a.createdAt - b.createdAt ||
        a.nodeKey.localeCompare(b.nodeKey) ||
        (a.itemId ?? "").localeCompare(b.itemId ?? ""),
    );

  let sitting = 0;
  let previousAt: number | undefined;
  return chronological.map((attempt) => {
    if (
      previousAt !== undefined &&
      attempt.createdAt - previousAt > SPIRAL_GAP_MS
    ) {
      sitting += 1;
    }
    previousAt = attempt.createdAt;
    return { attempt, sitting };
  });
}

function missExamples(
  misses: readonly IndexedAttempt[],
): WeeklyMathMissExample[] {
  return misses
    .filter(({ attempt }) => Boolean(attempt.stemSnapshot?.trim()))
    .slice(-3)
    .map(({ attempt }) => ({
      stem: attempt.stemSnapshot!.trim(),
      ...(attempt.answerText?.trim()
        ? { learnerAnswer: attempt.answerText.trim() }
        : {}),
      ...(attempt.expectedAnswer?.trim()
        ? { expectedAnswer: attempt.expectedAnswer.trim() }
        : {}),
      isDontKnow: attempt.explanationReason === "dont_know",
    }));
}

function lifecycleOutcome(
  lifecycle: NonNullable<WeeklyMathTopicAttempt["breakerLifecycle"]>,
): WeeklyMathSupportOutcome {
  if (lifecycle.freshResult) {
    return lifecycle.freshResult.correct ? "fresh_correct" : "fresh_missed";
  }
  if (lifecycle.easyExitedAt !== undefined) return "easy_exited";
  if (lifecycle.coachEscalatedAt !== undefined) return "coach_escalated";
  if (lifecycle.repairCompletedAt !== undefined) return "repair_completed";
  if (lifecycle.repairStartedAt !== undefined) return "repair_started";
  return "triggered";
}

type SameTopicBreakerEvidence = {
  /** Recorded step-ins (a lifecycle or legacy `breaker` on the third miss). */
  count: number;
  /** Maximal same-topic runs of three counted misses in one sitting. */
  runCount: number;
  supportOutcome?: WeeklyMathSupportOutcome;
  supportCompletedAt?: number;
};

function sameTopicBreakerEvidence(
  indexed: readonly IndexedAttempt[],
): Map<string, SameTopicBreakerEvidence> {
  const relevant = indexed.filter(
    ({ attempt }) =>
      isBreakerCountedAttempt(attempt) ||
      (attempt.correct && isBreakerLaneAttempt(attempt)),
  );
  const evidence = new Map<string, SameTopicBreakerEvidence>();
  for (let index = 2; index < relevant.length; index += 1) {
    const current = relevant[index];
    const key = `${current.attempt.domain}\u0000${current.attempt.nodeKey}`;
    // A persistent-skill opener is not a step-in: counting it would make
    // "stepped in after three misses in a row" untrue in the #math post.
    const lifecycle =
      current.attempt.breakerLifecycle?.version === 2 &&
      !isPersistentEntry(current.attempt.breakerLifecycle) &&
      current.attempt.breakerLifecycle.triggerNodeKey === current.attempt.nodeKey
        ? current.attempt.breakerLifecycle
        : undefined;
    const sameTopicMiss = ({ attempt, sitting }: IndexedAttempt) =>
      !attempt.correct &&
      sitting === current.sitting &&
      `${attempt.domain}\u0000${attempt.nodeKey}` === key;
    // `relevant` holds counted misses and counted-lane correct answers, the
    // rows `breakerMissStreakAttempts` reads, so three same-topic misses in a
    // row here are three counted misses in a row in this sitting.
    const recent = relevant.slice(index - 2, index + 1);
    if (!recent.every(sameTopicMiss)) continue;
    // The run also follows the streak's gap rule: neighbouring counted misses
    // at most SPIRAL_GAP_MS apart. A sitting can be bridged by work the streak
    // never counts (a stretch answer, an excluded miss); the streak breaks
    // there, so the run does too. (The streak's 24-row scan limit is not
    // mirrored: this reads the whole window.)
    const closeTo = (newer: IndexedAttempt, older: IndexedAttempt) =>
      newer.attempt.createdAt - older.attempt.createdAt <= SPIRAL_GAP_MS;
    const isRun = closeTo(recent[1], recent[0]) && closeTo(recent[2], recent[1]);
    // Count each maximal run once: a fourth miss extends the run it is in.
    const extendsRun =
      index >= 3 &&
      sameTopicMiss(relevant[index - 3]) &&
      closeTo(recent[0], relevant[index - 3]) &&
      closeTo(recent[1], recent[0]);
    const prior = evidence.get(key);
    if (isRun && !extendsRun) {
      evidence.set(key, {
        count: prior?.count ?? 0,
        runCount: (prior?.runCount ?? 0) + 1,
        ...(prior?.supportOutcome
          ? {
              supportOutcome: prior.supportOutcome,
              ...(prior.supportCompletedAt !== undefined
                ? { supportCompletedAt: prior.supportCompletedAt }
                : {}),
            }
          : {}),
      });
    }
    if ((current.attempt.breaker?.streak ?? 0) < 3 && !lifecycle) continue;

    // A recorded step-in on the run's third miss: the "stepped in" count.
    const withRun = evidence.get(key);
    evidence.set(key, {
      count: (withRun?.count ?? 0) + 1,
      // Never double counted: the run, if there is one, was counted above.
      runCount: withRun?.runCount ?? 0,
      ...(lifecycle
        ? {
            supportOutcome: lifecycleOutcome(lifecycle),
            ...(lifecycle.freshResult
              ? { supportCompletedAt: lifecycle.freshResult.completedAt }
              : {}),
          }
        : withRun?.supportOutcome
          ? {
              supportOutcome: withRun.supportOutcome,
              ...(withRun.supportCompletedAt !== undefined
                ? { supportCompletedAt: withRun.supportCompletedAt }
                : {}),
            }
          : {}),
    });
  }
  return evidence;
}

/**
 * Rank concrete weekly practice topics from the canonical attempt log.
 */
export function weeklyMathTopics(
  attempts: readonly WeeklyMathTopicAttempt[],
  since: number,
  now: number,
  /** `topicKey(domain, nodeKey)` of last week's topics. */
  lastWeekTopicKeys: ReadonlySet<string> = new Set(),
): WeeklyMathTopicEvidence[] {
  const indexed = indexedAttempts(attempts, since, now);
  const breakerEvidence = sameTopicBreakerEvidence(indexed);
  const byNode = new Map<string, IndexedAttempt[]>();
  for (const attempt of indexed) {
    const key = `${attempt.attempt.domain}\u0000${attempt.attempt.nodeKey}`;
    const rows = byNode.get(key) ?? [];
    rows.push(attempt);
    byNode.set(key, rows);
  }

  const topics: WeeklyMathTopicEvidence[] = [];
  for (const rows of byNode.values()) {
    const first = rows[0];
    const latest = rows.at(-1);
    if (!first || !latest) continue;
    const misses = rows.filter(({ attempt }) => !attempt.correct);
    if (misses.length < WEEKLY_TOPIC_MIN_MISSES) continue;

    const missSittings = new Set(misses.map(({ sitting }) => sitting));
    const days = new Map<string, number>();
    for (const { attempt } of misses) {
      const key = dayKey(attempt.createdAt);
      if (!days.has(key)) days.set(key, attempt.createdAt);
    }
    const breaker =
      breakerEvidence.get(
        `${first.attempt.domain}\u0000${first.attempt.nodeKey}`,
      );
    const breakerCount = breaker?.count ?? 0;
    const sameSittingRunCount = breaker?.runCount ?? 0;
    let trailingCorrectCount = 0;
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (!rows[index].attempt.correct) break;
      trailingCorrectCount += 1;
    }
    const supportClosed =
      breaker?.supportOutcome === "fresh_correct" &&
      breaker.supportCompletedAt !== undefined &&
      !misses.some(
        ({ attempt }) => attempt.createdAt > breaker.supportCompletedAt!,
      );
    const recurred = lastWeekTopicKeys.has(
      topicKey(first.attempt.domain, first.attempt.nodeKey),
    );
    // Only unassisted correct answers show recovery: a correct answer given
    // with the worked steps showing settles nothing.
    let trailingUnassistedCorrect = 0;
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const { attempt } = rows[index];
      if (!attempt.correct) break;
      // A helped answer neither shows recovery nor cancels an earlier one.
      if (attempt.scaffolded === true) continue;
      trailingUnassistedCorrect += 1;
    }
    const unassistedCorrect = rows.filter(
      ({ attempt }) => attempt.correct && attempt.scaffolded !== true,
    ).length;
    const settled =
      trailingUnassistedCorrect > 0 ||
      supportClosed ||
      misses.length / (misses.length + unassistedCorrect) <
        WEEKLY_SETTLED_MAX_MISS_SHARE;
    const notAttempted = misses.every(({ attempt }) => isNotAttempted(attempt));
    const tier: WeeklyMathTopicTier = settled
      ? "settled"
      : notAttempted
        ? recurred
          ? "persistent"
          : "notYet"
        : recurred ||
            missSittings.size >= WEEKLY_PERSISTENT_MIN_SITTINGS ||
            breakerCount > 0 ||
            sameSittingRunCount > 0
          ? "persistent"
          : "watching";

    topics.push({
      domain: first.attempt.domain,
      nodeKey: first.attempt.nodeKey,
      tier,
      attemptCount: rows.length,
      missCount: misses.length,
      correctCount: rows.length - misses.length,
      missSittingCount: missSittings.size,
      dayCount: days.size,
      dayLabels: [...days.values()].map(dayLabel),
      firstAt: first.attempt.createdAt,
      lastAt: latest.attempt.createdAt,
      latestAttemptCorrect: latest.attempt.correct,
      trailingCorrectCount,
      breakerCount,
      sameSittingRunCount,
      recurred,
      notAttempted,
      ...(breaker?.supportOutcome
        ? { supportOutcome: breaker.supportOutcome }
        : {}),
      missExamples: missExamples(misses),
    });
  }

  const tierRank: Record<WeeklyMathTopicTier, number> = {
    persistent: 4,
    watching: 3,
    notYet: 2,
    settled: 1,
  };
  return topics.sort(
    (a, b) =>
      tierRank[b.tier] - tierRank[a.tier] ||
      b.missCount - a.missCount ||
      b.missSittingCount - a.missSittingCount ||
      b.breakerCount - a.breakerCount ||
      b.sameSittingRunCount - a.sameSittingRunCount ||
      Number(a.latestAttemptCorrect) - Number(b.latestAttemptCorrect) ||
      b.lastAt - a.lastAt ||
      a.domain.localeCompare(b.domain) ||
      a.nodeKey.localeCompare(b.nodeKey),
  );
}

/**
 * The topics the classifier puts in tier `persistent` over the
 * PERSISTENT_TOPIC_WINDOW_MS (14 days) ending `now`, run exactly the way the Friday
 * #math digest runs it (convex/practiceDigest.ts priorityTopicsFor): the newer
 * half is "this week", the older half only answers "did it come up last week",
 * so the calibrated cutoffs above mean what they meant there. Pure.
 */
export function persistentTopics(
  attempts: readonly WeeklyMathTopicAttempt[],
  now: number,
): WeeklyMathTopicEvidence[] {
  const windowStart = now - PERSISTENT_TOPIC_WINDOW_MS;
  const weekStart = now - PERSISTENT_TOPIC_WINDOW_MS / 2;
  const lastWeekKeys = new Set(
    weeklyMathTopics(
      attempts.filter((a) => (a.createdAt ?? 0) < weekStart),
      windowStart,
      weekStart,
    ).map((topic) => topicKey(topic.domain, topic.nodeKey)),
  );
  return weeklyMathTopics(attempts, weekStart, now, lastWeekKeys).filter(
    (topic) => topic.tier === "persistent",
  );
}
