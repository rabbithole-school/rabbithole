/**
 * `breakerLifecycle.entry: "persistent"` (schema.ts) marks the next-sitting
 * opener for a persistent skill, not a three-misses-in-a-row step-in. Every
 * reader that finds, resumes or counts step-ins ignores it. One
 * fixture per reader; the opener itself is pinned in persistentOpener.test.ts.
 */
import { convexTest } from "convex-test";
import type { TestConvex } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  canonicalItemIdentity,
  gradeTemplateItem,
  makeItemId,
} from "../lib/practice/session";
import { weeklyMathTopics } from "../lib/practice/weeklyMathTopics";
import { WHOLE_NUMBER_ARITHMETIC_DOMAIN } from "../seed/wholeNumberArithmeticGraph";
import {
  seedScholarInInstitution,
  seedTestInstitution,
} from "./institutionTestHelpers";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

type TC = TestConvex<typeof schema>;
const DOMAIN = WHOLE_NUMBER_ARITHMETIC_DOMAIN;
const SKILL = "count_to_10";
const MINUTE = 60_000;
const DAY = 86_400_000;

async function seedScholar(t: TC, username: string) {
  return seedScholarInInstitution(t, {
    institutionId: await seedTestInstitution(t),
    // Hoku Makani, from the fictional dev cast (convex/seed/devPersonas.ts).
    name: "Hoku Makani",
    username,
  });
}

async function asUser(t: TC, userId: Id<"users">) {
  const sessionId = await t.run(async (ctx) => {
    const session: Omit<Doc<"authSessions">, "_id" | "_creationTime"> = {
      userId,
      expirationTime: Date.now() + 3_600_000,
    };
    return ctx.db.insert("authSessions", session);
  });
  return t.withIdentity({ subject: `${userId}|${sessionId}`, issuer: "https://convex.dev" });
}

async function seedMastery(t: TC, scholarId: Id<"users">) {
  const now = Date.now();
  await t.run(async (ctx) => {
    await ctx.db.insert("practiceMastery", {
      scholarId,
      domain: DOMAIN,
      skillKey: SKILL,
      repetition: 4,
      halfLifeDays: 6,
      lastPracticedAt: now,
      lastAttemptAt: now,
      frontier: false,
      source: "practice",
      updatedAt: now,
    });
  });
}

type Lifecycle = NonNullable<Doc<"practiceAttempts">["breakerLifecycle"]>;

async function insertMiss(
  t: TC,
  scholarId: Id<"users">,
  at: number,
  over: Partial<Doc<"practiceAttempts">> = {},
) {
  return t.run((ctx) =>
    ctx.db.insert("practiceAttempts", {
      scholarId,
      nodeKey: SKILL,
      itemId: makeItemId(SKILL, at % 100_000),
      correct: false,
      domain: DOMAIN,
      lane: "review",
      breakerEligible: true,
      createdAt: at,
      ...over,
    }),
  );
}

function persistent(at: number, over: Partial<Lifecycle> = {}): Lifecycle {
  return { version: 2, entry: "persistent", triggerNodeKey: SKILL, triggeredAt: at, ...over };
}

/** A template item on SKILL that renders differently from `other`. */
function distinctTemplateItem(other: string): string {
  for (let seed = 1; ; seed += 1) {
    const itemId = makeItemId(SKILL, seed);
    if (canonicalItemIdentity(itemId) !== canonicalItemIdentity(other)) return itemId;
  }
}

async function scheduled(t: TC) {
  return t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
}

describe("persistent entries are ignored by step-in readers", () => {
  test("submitAnswer: a miss streak around an opener opens no step-in and leaves the opener alone", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.practiceSkills.seedGraph, {});
    const scholar = await seedScholar(t, "persistent_reader_backoff");
    await seedMastery(t, scholar);
    const now = Date.now();
    const opener = await insertMiss(t, scholar, now - 2 * MINUTE, {
      breakerLifecycle: persistent(now - 2 * MINUTE),
    });
    await insertMiss(t, scholar, now - MINUTE);

    const asScholar = await asUser(t, scholar);
    const result = await asScholar.mutation(api.practiceSkills.submitAnswer, {
      scholarId: scholar,
      itemId: makeItemId(SKILL, 4242),
      answer: "999999",
    });
    expect(result).not.toHaveProperty("backOff");
    expect(result).not.toHaveProperty("breakerRecovery");
    const trigger = await t.run((ctx) => ctx.db.get(result.attemptId!));
    expect(trigger?.breakerLifecycle).toBeUndefined();
    const openerRow = await t.run((ctx) => ctx.db.get(opener));
    expect(openerRow?.breakerLifecycle).toEqual(persistent(now - 2 * MINUTE));
  });

  test("activeBreakerEpisode: a streak whose only lifecycle is an opener reports no episode", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t, "persistent_reader_active");
    const now = Date.now();
    await insertMiss(t, scholar, now - 3 * MINUTE);
    await insertMiss(t, scholar, now - 2 * MINUTE);
    await insertMiss(t, scholar, now - MINUTE, {
      breakerLifecycle: persistent(now - MINUTE, { coachEscalatedAt: now - MINUTE }),
    });

    const asScholar = await asUser(t, scholar);
    expect(
      await asScholar.query(api.practiceSkills.activeBreakerEpisode, { scholarId: scholar, now }),
    ).toBeNull();
  });

  test("recordBreakerOutcome: an opener's trigger takes no legacy telemetry and schedules nothing", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t, "persistent_reader_outcome");
    const now = Date.now();
    const opener = await insertMiss(t, scholar, now - DAY, { breakerLifecycle: persistent(now) });
    const row = await t.run((ctx) => ctx.db.get(opener));

    const asScholar = await asUser(t, scholar);
    const result = await asScholar.mutation(api.practiceSkills.recordBreakerOutcome, {
      scholarId: scholar,
      attemptId: opener,
      itemId: row!.itemId!,
      streak: 3,
      offer: "accepted",
    });
    expect(result).toEqual({ recorded: false });
    expect((await t.run((ctx) => ctx.db.get(opener)))?.breaker).toBeUndefined();
    expect(await scheduled(t)).toHaveLength(0);
  });

  test("recordBreakerRecoveryLifecycle: returns the entry and schedules nothing", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t, "persistent_reader_lifecycle");
    const now = Date.now();
    const opener = await insertMiss(t, scholar, now - DAY, { breakerLifecycle: persistent(now) });

    const asScholar = await asUser(t, scholar);
    const result = await asScholar.mutation(api.practiceSkills.recordBreakerRecoveryLifecycle, {
      scholarId: scholar,
      triggerAttemptId: opener,
      event: "repair_unavailable",
    });
    expect(result.recorded).toBe(true);
    expect(result.lifecycle?.entry).toBe("persistent");
    expect(result.lifecycle?.repairUnavailableAt).toBeDefined();
    expect(await scheduled(t)).toHaveLength(0);
  });

  test("persistBreakerGrade: a graded fresh problem is recorded on the opener", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.practiceSkills.seedGraph, {});
    const scholar = await seedScholar(t, "persistent_reader_grade");
    await seedMastery(t, scholar);
    const now = Date.now();
    const freshItemId = makeItemId(SKILL, 31337);
    const opener = await insertMiss(t, scholar, now - DAY, {
      itemId: distinctTemplateItem(freshItemId),
      breakerLifecycle: persistent(now - MINUTE, {
        coachEscalatedAt: now - MINUTE,
        freshItemId,
        freshIssuedAt: now - MINUTE,
      }),
    });

    const asScholar = await asUser(t, scholar);
    const result = await asScholar.mutation(api.practiceSkills.submitAnswer, {
      scholarId: scholar,
      itemId: freshItemId,
      answer: gradeTemplateItem(freshItemId, "0")!.correctAnswer,
      breakerTriggerAttemptId: opener,
    });
    expect(result.correct).toBe(true);
    const lifecycle = (await t.run((ctx) => ctx.db.get(opener)))?.breakerLifecycle;
    expect(lifecycle?.freshResult?.correct).toBe(true);
  });

  test("weekly #math topics: an opener does not count as a step-in", () => {
    const now = 1_000 * DAY;
    const misses = (lifecycle?: Lifecycle) =>
      [3, 2, 1].map((ago, index) => ({
        domain: DOMAIN,
        nodeKey: SKILL,
        itemId: `${SKILL}#${ago}`,
        correct: false,
        lane: "review",
        createdAt: now - ago * MINUTE,
        ...(index === 2 && lifecycle ? { breakerLifecycle: lifecycle } : {}),
      }));
    const count = (lifecycle?: Lifecycle) =>
      weeklyMathTopics(misses(lifecycle), now - 7 * DAY, now)[0]?.breakerCount;
    expect(count({ version: 2, triggerNodeKey: SKILL, triggeredAt: now })).toBe(1);
    expect(count(persistent(now))).toBe(0);
  });

});
