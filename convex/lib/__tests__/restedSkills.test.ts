/**
 * A skill that is not landing rests for the rest of the sitting:
 * `persistentTopics` (the weekly classifier over 14 days), `currentSitting`
 * and `restedSkillKeys` (lib/practice/restedSkills.ts), and the scheduler's
 * `excludedSkillKeys` hard filter they feed. The practiceSession wiring is
 * pinned in convex/__tests__/restedSkillServe.test.ts.
 */
import { describe, expect, test } from "vitest";
import {
  currentSitting,
  openerStoredItemIds,
  persistentPlan,
  restedSkillKeys,
  type PersistentPlanAttempt,
} from "../practice/restedSkills";
import { isBreakerCountedAttempt, SPIRAL_GAP_MS } from "../practice/spiralBreaker";
import {
  FLUENT_REPS,
  nextPractice,
  type GraphEdge,
  type SkillState,
} from "../practice/scheduler";
import {
  persistentTopics,
  type WeeklyMathTopicAttempt,
} from "../practice/weeklyMathTopics";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MINUTE = 60_000;
const NOW = 1_000 * DAY;

function attempt(
  nodeKey: string,
  ageMs: number,
  over: Partial<WeeklyMathTopicAttempt> = {},
): WeeklyMathTopicAttempt {
  return {
    domain: "whole-number-arithmetic",
    nodeKey,
    itemId: `${nodeKey}-${ageMs}`,
    correct: false,
    lane: "review",
    createdAt: NOW - ageMs,
    ...over,
  };
}

/** One miss on each of three days this week: the classifier's `persistent`. */
const threeSittings = (nodeKey: string) => [
  attempt(nodeKey, 72 * HOUR),
  attempt(nodeKey, 48 * HOUR),
  attempt(nodeKey, 24 * HOUR),
];

// ── persistentTopics (brought from the persistent practice flag) ───────────

describe("persistentTopics", () => {
  test("returns the persistent tier, with what the classifier saw", () => {
    expect(persistentTopics(threeSittings("a"), NOW)).toMatchObject([
      {
        domain: "whole-number-arithmetic",
        nodeKey: "a",
        tier: "persistent",
        missCount: 3,
        dayCount: 3,
        missSittingCount: 3,
        recurred: false,
      },
    ]);
  });

  test("leaves out watching, settled, and not-yet-taught topics", () => {
    const watching = [attempt("w", 2 * HOUR), attempt("w", HOUR)];
    const settled = [
      ...threeSittings("s"),
      attempt("s", HOUR, { correct: true }),
    ];
    const notYet = threeSittings("n").map((a) => ({
      ...a,
      explanationReason: "dont_know",
    }));
    expect(persistentTopics([...watching, ...settled, ...notYet], NOW)).toEqual(
      [],
    );
  });

  test("the older week only answers 'did it come up last week'", () => {
    // Two misses in one sitting is `watching` alone; back from last week it is
    // `persistent`. Nothing older than the 14-day window counts.
    const thisWeek = [attempt("r", 2 * HOUR), attempt("r", HOUR)];
    const lastWeek = [
      attempt("r", 10 * DAY),
      attempt("r", 10 * DAY - 0.1 * HOUR),
    ];
    const tooOld = [
      attempt("o", 15 * DAY),
      attempt("o", 15 * DAY - 0.1 * HOUR),
    ];
    const topics = persistentTopics(
      [
        ...thisWeek,
        ...lastWeek,
        ...tooOld,
        attempt("o", 2 * HOUR),
        attempt("o", HOUR),
      ],
      NOW,
    );
    expect(topics.map((t) => [t.nodeKey, t.recurred])).toEqual([["r", true]]);
  });
});

// ── The sitting in progress ────────────────────────────────────────────────

describe("currentSitting", () => {
  test("a gap just under SPIRAL_GAP_MS keeps one sitting", () => {
    const older = attempt("a", 10 * MINUTE + SPIRAL_GAP_MS - 1);
    const newer = attempt("a", 10 * MINUTE);
    expect(currentSitting([older, newer], NOW)).toEqual([older, newer]);
  });

  test("a gap just over SPIRAL_GAP_MS starts a new sitting", () => {
    const older = attempt("a", 10 * MINUTE + SPIRAL_GAP_MS + 1);
    const newer = attempt("a", 10 * MINUTE);
    expect(currentSitting([older, newer], NOW)).toEqual([newer]);
  });

  test("is empty once the newest attempt is older than SPIRAL_GAP_MS", () => {
    expect(currentSitting([attempt("a", SPIRAL_GAP_MS + 1)], NOW)).toEqual([]);
    // Exactly at the gap the sitting is still open (same `>` as the breaker).
    expect(currentSitting([attempt("a", SPIRAL_GAP_MS)], NOW)).toHaveLength(1);
    expect(currentSitting([], NOW)).toEqual([]);
  });

  test("grade-only retry rows neither extend nor join a sitting", () => {
    const retry = attempt("a", 5 * MINUTE, { retry: true });
    expect(currentSitting([attempt("a", 2 * HOUR), retry], NOW)).toEqual([]);
  });
});

// ── restedSkillKeys ────────────────────────────────────────────────────────

describe("restedSkillKeys", () => {
  test("persistent + a counted miss this sitting → rested", () => {
    const rows = [...threeSittings("a"), attempt("a", 10 * MINUTE)];
    expect([...restedSkillKeys(rows, NOW)]).toEqual(["a"]);
  });

  test("persistent with no miss this sitting → not rested", () => {
    // No live sitting at all…
    expect(restedSkillKeys(threeSittings("a"), NOW).size).toBe(0);
    // …or a live sitting spent on another skill.
    const rows = [...threeSittings("a"), attempt("b", 10 * MINUTE)];
    expect(restedSkillKeys(rows, NOW).size).toBe(0);
  });

  test("not persistent, even with misses this sitting → not rested", () => {
    const rows = [attempt("w", 20 * MINUTE), attempt("w", 10 * MINUTE)];
    expect(restedSkillKeys(rows, NOW).size).toBe(0);
  });

  test("a miss the breaker does not count (placement, contained) does not rest", () => {
    const placement = [
      ...threeSittings("a"),
      attempt("a", 10 * MINUTE, { lane: "placement" }),
    ];
    const contained = [
      ...threeSittings("a"),
      attempt("a", 10 * MINUTE, { breakerEligible: false }),
    ];
    expect(restedSkillKeys(placement, NOW).size).toBe(0);
    expect(restedSkillKeys(contained, NOW).size).toBe(0);
  });

  test("a same-skill step-in this sitting rests the skill (classifier: breakerCount > 0)", () => {
    // Three misses in a row on one skill, one sitting, nothing earlier: the
    // three-miss step-in fired and never closed with a fresh correct answer.
    // The calibrated classifier calls that `persistent`, so the skill rests.
    const rows = [
      attempt("a", 20 * MINUTE),
      attempt("a", 15 * MINUTE),
      attempt("a", 10 * MINUTE, { breaker: { streak: 3 } }),
    ];
    expect(persistentTopics(rows, NOW)[0]).toMatchObject({
      nodeKey: "a",
      breakerCount: 1,
      missSittingCount: 1,
    });
    expect([...restedSkillKeys(rows, NOW)]).toEqual(["a"]);
  });

  test("a same-skill step-in that ended fresh_correct does not rest", () => {
    // The step-in's fresh item came back correct and nothing was missed after
    // it: the classifier calls the topic settled (supportClosed), not persistent.
    const rows = [
      attempt("a", 20 * MINUTE),
      attempt("a", 15 * MINUTE),
      attempt("a", 10 * MINUTE, {
        breakerLifecycle: {
          version: 2,
          triggerNodeKey: "a",
          triggeredAt: NOW - 10 * MINUTE,
          freshItemId: "a-fresh",
          freshResult: {
            attemptId: "fresh-attempt",
            itemId: "a-fresh",
            correct: true,
            completedAt: NOW - 5 * MINUTE,
          },
        },
      }),
    ];
    expect(persistentTopics(rows, NOW)).toEqual([]);
    expect(restedSkillKeys(rows, NOW).size).toBe(0);
  });

  test("the rest ends at the next sitting gap", () => {
    const rows = [...threeSittings("a"), attempt("a", 10 * MINUTE)];
    expect(restedSkillKeys(rows, NOW + 20 * MINUTE).size).toBe(1);
    expect(restedSkillKeys(rows, NOW + SPIRAL_GAP_MS).size).toBe(0);
  });
});

// ── The scheduler's excludedSkillKeys ──────────────────────────────────────

const fluentDue: SkillState = {
  repetition: FLUENT_REPS,
  halfLifeDays: 1,
  lastPracticedAt: NOW - 10 * DAY,
};
const fluentFresh: SkillState = {
  repetition: FLUENT_REPS,
  halfLifeDays: 30,
  lastPracticedAt: NOW,
};
const stateOfFrom =
  (states: Record<string, SkillState>) =>
  (key: string): SkillState =>
    states[key] ?? { repetition: 0, halfLifeDays: 1 };

describe("nextPractice — excludedSkillKeys", () => {
  const keys = ["due", "rested_due", "rem", "rested_rem", "new", "rested_new"];
  const edges: GraphEdge[] = [];
  const states = {
    due: fluentDue,
    rested_due: fluentDue,
    rem: fluentFresh,
    rested_rem: fluentFresh,
  };

  test("an excluded key is absent from reviews and frontier", () => {
    const rested = new Set(["rested_due", "rested_new", "rested_rem"]);
    const q = nextPractice(keys, edges, stateOfFrom(states), NOW, 12, {
      excludedSkillKeys: rested,
    });
    expect(q.map((i) => i.key)).toEqual(["due", "new"]);
    // The same keys are served when nothing rests.
    const open = nextPractice(keys, edges, stateOfFrom(states), NOW, 12, {});
    expect(open.map((i) => i.key)).toEqual(
      expect.arrayContaining(["rested_due", "rested_new"]),
    );
  });

  test("an excluded key is absent from the calibration lane and the challenge tail", () => {
    const gradeOf = (key: string) => (key.endsWith("hi") ? "5" : "2");
    const calibrated = ["cal", "rested_cal"];
    const opts = {
      gradeOf,
      scholarBandCeiling: 2,
      calibrationSkillKeys: calibrated,
    };
    const allKeys = ["cal", "rested_cal", "hi", "rested_hi"];
    const open = nextPractice(allKeys, [], stateOfFrom({}), NOW, 12, opts);
    expect(open.map((i) => i.key)).toEqual(
      expect.arrayContaining(["rested_cal", "rested_hi"]),
    );
    expect(open.find((i) => i.key === "rested_hi")?.reason).toBe("challenge");

    const q = nextPractice(allKeys, [], stateOfFrom({}), NOW, 12, {
      ...opts,
      excludedSkillKeys: new Set(["rested_cal", "rested_hi"]),
    });
    expect(q.map((i) => i.key)).not.toContain("rested_cal");
    expect(q.map((i) => i.key)).not.toContain("rested_hi");
    expect(q.map((i) => i.key)).toEqual(expect.arrayContaining(["cal", "hi"]));
  });

  test("an excluded key still gates its dependents without being served", () => {
    const q = nextPractice(
      ["gate", "next"],
      [{ fromKey: "gate", toKey: "next" }],
      stateOfFrom({ gate: fluentDue }),
      NOW,
      12,
      { excludedSkillKeys: new Set(["gate"]) },
    );
    expect(q.map((i) => i.key)).toEqual(["next"]);
  });

  test("excluding everything leaves the scheduler's output empty (the caller serves instead)", () => {
    const q = nextPractice(keys, edges, stateOfFrom(states), NOW, 12, {
      excludedSkillKeys: new Set(keys),
    });
    expect(q).toEqual([]);
  });

  test("an empty set is byte-identical to no option", () => {
    const base = nextPractice(keys, edges, stateOfFrom(states), NOW, 12, {});
    const empty = nextPractice(keys, edges, stateOfFrom(states), NOW, 12, {
      excludedSkillKeys: new Set(),
    });
    expect(empty).toEqual(base);
  });
});

// ── persistentPlan: the next-sitting opener ────────────────────────────────

describe("persistentPlan", () => {
  type Lifecycle = NonNullable<WeeklyMathTopicAttempt["breakerLifecycle"]>;
  let counter = 0;
  const row = (
    nodeKey: string,
    ageMs: number,
    over: Partial<PersistentPlanAttempt> = {},
  ): PersistentPlanAttempt => ({
    _id: `row_${++counter}`,
    ...attempt(nodeKey, ageMs),
    ...over,
  });
  const persistentRows = (nodeKey: string) => [
    row(nodeKey, 72 * HOUR),
    row(nodeKey, 48 * HOUR),
    row(nodeKey, 24 * HOUR),
  ];
  const opener = (atAgo: number, over: Partial<Lifecycle> = {}): Lifecycle => ({
    version: 2,
    entry: "persistent",
    triggerNodeKey: "a",
    triggeredAt: NOW - atAgo,
    ...over,
  });

  test("a pending skill opens on its newest talkable miss", () => {
    const rows = persistentRows("a");
    const plan = persistentPlan(rows, NOW);
    expect(plan.nodes).toMatchObject([
      {
        nodeKey: "a",
        rested: false,
        opener: { status: "pending", triggerAttemptId: rows[2]._id },
        openerImpossible: false,
      },
    ]);
    expect(plan.candidates).toEqual([
      {
        domain: "whole-number-arithmetic",
        nodeKey: "a",
        triggerAttemptId: rows[2]._id,
        status: "pending",
      },
    ]);
    // The newest miss cannot be talked through: the next newest can.
    const older = persistentPlan(rows, NOW, (id) => id !== rows[2].itemId);
    expect(older.nodes[0].opener.triggerAttemptId).toBe(rows[1]._id);
  });

  test("no talkable miss: openerImpossible, and no candidate", () => {
    const plan = persistentPlan(persistentRows("a"), NOW, () => false);
    expect(plan.nodes[0]).toMatchObject({
      opener: { status: "pending" },
      openerImpossible: true,
    });
    expect(plan.nodes[0].opener.triggerAttemptId).toBeUndefined();
    expect(plan.candidates).toEqual([]);
  });

  test("a miss owned by a step-in never starts an opener", () => {
    const rows = persistentRows("a");
    rows[2].breakerLifecycle = { version: 2, triggerNodeKey: "a", triggeredAt: NOW - 24 * HOUR };
    expect(persistentPlan(rows, NOW).nodes[0].opener.triggerAttemptId).toBe(rows[1]._id);
  });

  test("an opener finished this sitting rests its skill and ends openers for the sitting", () => {
    const rows = [...persistentRows("a"), ...persistentRows("b")];
    // Stopped five minutes ago, with no attempt written: its own events make the sitting.
    rows[2].breakerLifecycle = opener(10 * MINUTE, { coachEscalatedAt: NOW - 8 * MINUTE, stoppedAt: NOW - 5 * MINUTE });
    const plan = persistentPlan(rows, NOW);
    expect(plan.rested).toEqual(new Set(["a"]));
    expect(plan.nodes.find((node) => node.nodeKey === "a")?.opener.status).toBe("done");
    expect(plan.nodes.find((node) => node.nodeKey === "b")?.opener.status).toBe("pending");
    expect(plan.candidates).toEqual([]);
    expect(restedSkillKeys(rows, NOW)).toEqual(new Set(["a"]));
  });

  test("an opener finished in an earlier sitting rests nothing and never reopens", () => {
    const rows = [...persistentRows("a"), ...persistentRows("b")];
    rows[2].breakerLifecycle = opener(20 * HOUR, {
      coachEscalatedAt: NOW - 20 * HOUR,
      freshResult: { attemptId: "fresh", itemId: "a#9", correct: false, completedAt: NOW - 20 * HOUR },
    });
    const plan = persistentPlan(rows, NOW);
    expect(plan.rested).toEqual(new Set());
    expect(plan.candidates.map((candidate) => candidate.nodeKey)).toEqual(["b"]);
  });

  test("an opener under way this sitting is the only candidate", () => {
    const rows = [...persistentRows("a"), ...persistentRows("b")];
    rows[2].breakerLifecycle = opener(3 * MINUTE, { coachEscalatedAt: NOW - 2 * MINUTE });
    expect(persistentPlan(rows, NOW).candidates).toEqual([
      expect.objectContaining({ nodeKey: "a", triggerAttemptId: rows[2]._id, status: "in_progress" }),
    ]);
  });

  test("an opener left under way in an earlier sitting resumes before a new one", () => {
    const rows = [...persistentRows("b"), ...persistentRows("a")];
    rows[5].breakerLifecycle = opener(20 * HOUR, { coachEscalatedAt: NOW - 20 * HOUR });
    expect(persistentPlan(rows, NOW).candidates.map((c) => [c.nodeKey, c.status])).toEqual([
      ["a", "in_progress"],
      ["b", "pending"],
    ]);
  });

  test("a skill already attempted this sitting is not opened", () => {
    const rows = [...persistentRows("a"), row("a", 5 * MINUTE, { correct: true })];
    expect(persistentPlan(rows, NOW).candidates).toEqual([]);
  });

  test("openerStoredItemIds lists a persistent skill's stored misses, newest first", () => {
    const rows = [
      row("a", 72 * HOUR, { itemId: "gen#1" }),
      row("a", 48 * HOUR, { itemId: "a#7" }),
      row("a", 24 * HOUR, { itemId: "gen#2" }),
    ];
    expect(openerStoredItemIds(rows, NOW)).toEqual(["gen#2", "gen#1"]);
    expect(openerStoredItemIds(rows, NOW, 1)).toEqual(["gen#2"]);
  });
});

// ── Review fixes: one sitting boundary, the slot, the window margin ────────

describe("persistentPlan — review fixes", () => {
  type Lifecycle = NonNullable<WeeklyMathTopicAttempt["breakerLifecycle"]>;
  let counter = 0;
  const row = (
    nodeKey: string,
    ageMs: number,
    over: Partial<PersistentPlanAttempt> = {},
  ): PersistentPlanAttempt => ({ _id: `fix_${++counter}`, ...attempt(nodeKey, ageMs), ...over });
  const persistentRows = (nodeKey: string) => [
    row(nodeKey, 72 * HOUR),
    row(nodeKey, 48 * HOUR),
    row(nodeKey, 24 * HOUR),
  ];
  const opener = (nodeKey: string, over: Partial<Lifecycle>): Lifecycle => ({
    version: 2,
    entry: "persistent",
    triggerNodeKey: nodeKey,
    triggeredAt: NOW - 20 * HOUR,
    ...over,
  });

  test("an opener's events keep the sitting alive for an earlier miss's rest", () => {
    // `a` missed 40 minutes ago; `b`'s opener had events 25 and 10 minutes ago.
    const rows = [...persistentRows("a"), ...persistentRows("b"), row("a", 40 * MINUTE)];
    rows[5].breakerLifecycle = opener("b", {
      triggeredAt: NOW - 25 * MINUTE,
      coachEscalatedAt: NOW - 10 * MINUTE,
    });
    expect(persistentPlan(rows, NOW).rested.has("a")).toBe(true);
  });

  test("a resumed opener that finished this sitting takes the sitting's slot", () => {
    // Started yesterday; resumed and stopped now. `b` must not be offered next.
    const rows = [...persistentRows("a"), ...persistentRows("b")];
    rows[2].breakerLifecycle = opener("a", {
      coachEscalatedAt: NOW - 5 * MINUTE,
      stoppedAt: NOW - 2 * MINUTE,
    });
    const plan = persistentPlan(rows, NOW);
    expect(plan.candidates).toEqual([]);
    expect(plan.rested.has("a")).toBe(true);
  });

  test("a resumed opener under way this sitting is the only candidate", () => {
    const rows = [...persistentRows("a"), ...persistentRows("b")];
    rows[2].breakerLifecycle = opener("a", { coachEscalatedAt: NOW - 5 * MINUTE });
    expect(persistentPlan(rows, NOW).candidates.map((c) => c.nodeKey)).toEqual(["a"]);
  });

  test("an opener starts or resumes only on a miss from the newer half of the window", () => {
    const old = row("a", 8 * DAY);
    const rows = [old, ...persistentRows("a")];
    // Only the eight-day-old miss could be talked through: it is too close to
    // leaving the window, so there is no trigger.
    const plan = persistentPlan(rows, NOW, (id) => id === old.itemId);
    expect(plan.nodes[0].openerImpossible).toBe(true);
    // An opener left under way on that old miss is not resumed either.
    old.breakerLifecycle = opener("a", { triggeredAt: NOW - 7.5 * DAY, coachEscalatedAt: NOW - 7.5 * DAY });
    expect(persistentPlan(rows, NOW).candidates).toEqual([]);
  });
});

// ── restedSkillKeys is unchanged when no opener rows exist ─────────────────

/** #5002's restedSkillKeys, verbatim: the reference the new plan must match. */
function restedSkillKeysAt5002(
  attempts: readonly WeeklyMathTopicAttempt[],
  now: number,
): Set<string> {
  const rested = new Set<string>();
  const sitting = currentSitting(attempts, now);
  const missed = sitting.filter(
    (attempt) => !attempt.correct && isBreakerCountedAttempt(attempt),
  );
  if (missed.length === 0) return rested;
  for (const topic of persistentTopics(attempts, now)) {
    if (
      missed.some(
        (attempt) =>
          attempt.domain === topic.domain && attempt.nodeKey === topic.nodeKey,
      )
    ) {
      rested.add(topic.nodeKey);
    }
  }
  return rested;
}

describe("restedSkillKeys matches #5002 when no opener rows exist", () => {
  const fixtures: Record<string, WeeklyMathTopicAttempt[]> = {
    "persistent, missed this sitting": [...threeSittings("a"), attempt("a", 10 * MINUTE)],
    "no live sitting (early return)": threeSittings("a"),
    "empty (early return)": [],
    "live sitting on another skill": [...threeSittings("a"), attempt("b", 10 * MINUTE)],
    "live sitting, correct only (early return)": [
      ...threeSittings("a"),
      attempt("a", 10 * MINUTE, { correct: true }),
    ],
    "not persistent": [attempt("w", 20 * MINUTE), attempt("w", 10 * MINUTE)],
    "placement miss": [...threeSittings("a"), attempt("a", 10 * MINUTE, { lane: "placement" })],
    "contained miss": [...threeSittings("a"), attempt("a", 10 * MINUTE, { breakerEligible: false })],
    "same-skill step-in": [
      attempt("a", 20 * MINUTE),
      attempt("a", 15 * MINUTE),
      attempt("a", 10 * MINUTE, { breaker: { streak: 3 } }),
    ],
    "gap just under the sitting gap": [
      ...threeSittings("a"),
      attempt("a", 10 * MINUTE + SPIRAL_GAP_MS - 1),
      attempt("b", 10 * MINUTE),
    ],
    "gap just over the sitting gap": [
      ...threeSittings("a"),
      attempt("a", 10 * MINUTE + SPIRAL_GAP_MS + 1),
      attempt("b", 10 * MINUTE),
    ],
    "exactly at the gap": [...threeSittings("a"), attempt("a", SPIRAL_GAP_MS)],
    "retry only this sitting (early return)": [
      ...threeSittings("a"),
      attempt("a", 5 * MINUTE, { retry: true }),
    ],
    "two persistent skills, one missed": [
      ...threeSittings("a"),
      ...threeSittings("b"),
      attempt("b", 10 * MINUTE),
    ],
  };
  for (const [name, rows] of Object.entries(fixtures)) {
    test(name, () => {
      expect(restedSkillKeys(rows, NOW)).toEqual(restedSkillKeysAt5002(rows, NOW));
    });
  }
});

// ── Three in a row on one topic, with no step-in (2026-11-22) ─────────────
//
// The step-in no longer opens, so it no longer leaves a record. The classifier
// reads the same-sitting, same-topic run from the attempt log instead, so the
// same-skill loop the rest was built for still rests and still gets an opener.
describe("a same-sitting run without a step-in record", () => {
  let counter = 0;
  const row = (
    nodeKey: string,
    ageMs: number,
    over: Partial<PersistentPlanAttempt> = {},
  ): PersistentPlanAttempt => ({
    _id: `run_${++counter}`,
    ...attempt(nodeKey, ageMs),
    ...over,
  });

  test("three misses in a row on one topic: persistent, rested, and next sitting's opener", () => {
    const rows = [row("a", 3 * MINUTE), row("a", 2 * MINUTE), row("a", MINUTE)];
    expect(rows.every((r) => r.breakerLifecycle === undefined && r.breaker === undefined)).toBe(true);
    expect(persistentTopics(rows, NOW)).toMatchObject([
      { nodeKey: "a", tier: "persistent", breakerCount: 0, sameSittingRunCount: 1 },
    ]);
    expect(restedSkillKeys(rows, NOW)).toEqual(new Set(["a"]));
    const later = NOW + 2 * HOUR;
    expect(persistentPlan(rows, later).candidates).toEqual([
      {
        domain: "whole-number-arithmetic",
        nodeKey: "a",
        triggerAttemptId: rows[2]._id,
        status: "pending",
      },
    ]);
  });

  test("three misses on a topic that are not consecutive are not a run", () => {
    // A is missed three times in the sitting, never three in a row.
    const rows = ["a", "b", "a", "c", "a"].map((key, i) => row(key, (5 - i) * MINUTE));
    const topics = persistentTopics(rows, NOW);
    expect(topics).toEqual([]);
    expect(restedSkillKeys(rows, NOW)).toEqual(new Set());
  });

  test("counted misses bridged by stretch work past the streak's gap are not a run", () => {
    // (a) Stretch answers keep the sitting open, but the streak breaks on the
    // gap between counted misses; so does the run.
    const bridgedByStretch = [
      row("a", 56 * MINUTE),
      row("s", 36 * MINUTE, { lane: "stretch" }),
      row("s", 16 * MINUTE, { lane: "stretch" }),
      row("a", MINUTE),
      row("a", 0),
    ];
    expect(persistentTopics(bridgedByStretch, NOW)).toEqual([]);
  });

  test("counted misses bridged by an excluded miss past the streak's gap are not a run", () => {
    // (b) An excluded miss on the same topic is transparent, not a bridge.
    const bridgedByExcluded = [
      row("a", 51 * MINUTE),
      row("a", 26 * MINUTE, { breakerEligible: false }),
      row("a", MINUTE),
      row("a", 0),
    ];
    expect(persistentTopics(bridgedByExcluded, NOW)).toEqual([]);
    // Within the gap the same shapes are a run.
    const withinGap = [
      row("a", 29 * MINUTE),
      row("s", 15 * MINUTE, { lane: "stretch" }),
      row("a", MINUTE),
      row("a", 0),
    ];
    expect(persistentTopics(withinGap, NOW)[0]).toMatchObject({ sameSittingRunCount: 1 });
  });

  test("an excluded miss is transparent and a counted correct answer breaks the run", () => {
    const transparent = [
      row("a", 4 * MINUTE),
      row("a", 3 * MINUTE),
      row("a", 2 * MINUTE, { breakerEligible: false }),
      row("a", MINUTE),
    ];
    expect(persistentTopics(transparent, NOW)[0]).toMatchObject({ sameSittingRunCount: 1 });
    // Four counted misses in the sitting, broken by a counted correct answer.
    const broken = [
      row("a", 6 * MINUTE),
      row("a", 5 * MINUTE),
      row("a", 4 * MINUTE, { correct: true }),
      row("a", 3 * MINUTE),
      row("a", 2 * MINUTE),
    ];
    expect(persistentTopics(broken, NOW)).toEqual([]);
  });

  test("a historical step-in row is never double counted", () => {
    const stepIn = {
      version: 2 as const,
      triggerNodeKey: "a",
      triggeredAt: NOW - MINUTE,
    };
    const rows = [
      row("a", 3 * MINUTE),
      row("a", 2 * MINUTE),
      row("a", MINUTE, { breakerLifecycle: stepIn }),
    ];
    expect(persistentTopics(rows, NOW)).toMatchObject([
      { nodeKey: "a", tier: "persistent", breakerCount: 1, sameSittingRunCount: 1 },
    ]);
    // A step-in whose fresh problem came back right still settles the topic.
    const closed = [
      row("a", 3 * MINUTE),
      row("a", 2 * MINUTE),
      row("a", MINUTE, {
        breakerLifecycle: {
          ...stepIn,
          freshResult: {
            attemptId: "fresh" as never,
            itemId: "fresh",
            correct: true,
            completedAt: NOW - MINUTE / 2,
          },
        },
      }),
    ];
    expect(persistentTopics(closed, NOW)).toEqual([]);
  });
});

