/**
 * The persistent-skill opener on the server (lib/practice/restedSkills.ts
 * `persistentPlan`): a skill the weekly classifier calls persistent opens a
 * LATER sitting with the problem that tripped it, through the step-in's own
 * machinery (worked step, tutor, one fresh problem). practiceSession hands it
 * out as the `opener` sidecar only to a client that sends
 * `persistentOpener: true`; recordBreakerRecoveryLifecycle writes its
 * lifecycle (`entry: "persistent"`) on the first event.
 */
import { convexTest } from "convex-test";
import type { TestConvex } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { gradeTemplateItem, makeItemId } from "../lib/practice/session";
import { PRACTICE_DOMAINS } from "../lib/practice/domains";
import { hasTemplate } from "../lib/practice/templates";
import { handoffTurnOutcome } from "../../shared/practiceLoop";
import {
  HANDOFF_EMPTY_FALLBACK,
  PERSISTENT_CLOSING_LINE,
  PERSISTENT_HANDOFF_PROMPT_VERSION,
  PERSISTENT_LAST_TURN_MAX_TOKENS,
  PERSISTENT_PRIVACY_ANSWER,
} from "../lib/practice/handoff";
import { persistentTopics } from "../lib/practice/weeklyMathTopics";
import { WHOLE_NUMBER_ARITHMETIC_DOMAIN } from "../seed/wholeNumberArithmeticGraph";
import {
  grantStaffAccessToScholars,
  seedScholarInInstitution,
  seedStaffWithMembership,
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
const HOUR = 3_600_000;

let usernameCounter = 0;

async function seedScholar(t: TC) {
  return seedScholarInInstitution(t, {
    institutionId: await seedTestInstitution(t),
    // Lehua Torres, from the fictional dev cast (convex/seed/devPersonas.ts).
    name: "Lehua Torres",
    username: `opener_scholar_${++usernameCounter}`,
  });
}

// /practice-handoff calls the model; the opener's last-turn guard is tested
// against a mocked reply (nothing else in this file calls the SDK).
const modelCreate = vi.fn();
/** The tutor's own calls: the staff welfare check (#5016) shares the SDK mock. */
const handoffCalls = () =>
  modelCreate.mock.calls.filter(
    ([params]) => params?.tool_choice?.name !== "record_safety_check",
  );
// The opener-framing check can be made to throw (a transient query blip);
// otherwise it runs the real handler.
const allowedCheck = vi.hoisted(() => ({ throws: false }));
vi.mock("../practiceSkills", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../practiceSkills")>();
  const { internalQuery } = await import("../_generated/server");
  const { v } = await import("convex/values");
  const original = mod.persistentHandoffAllowed as unknown as {
    _handler: (ctx: unknown, args: unknown) => Promise<boolean>;
  };
  return {
    ...mod,
    persistentHandoffAllowed: internalQuery({
      args: { scholarId: v.id("users"), itemId: v.string() },
      returns: v.boolean(),
      handler: async (ctx, args) => {
        if (allowedCheck.throws) throw new Error("transient blip");
        return await original._handler(ctx, args);
      },
    }),
  };
});
vi.mock("@anthropic-ai/sdk", () => {
  class FakeAnthropic {
    messages = { create: modelCreate };
  }
  return { default: FakeAnthropic, Anthropic: FakeAnthropic };
});

async function asUser(t: TC, userId: Id<"users">) {
  const sessionId = await t.run(async (ctx) => {
    const session: Omit<Doc<"authSessions">, "_id" | "_creationTime"> = {
      userId,
      expirationTime: Date.now() + HOUR,
    };
    return ctx.db.insert("authSessions", session);
  });
  return t.withIdentity({ subject: `${userId}|${sessionId}`, issuer: "https://convex.dev" });
}

/**
 * A counted miss on each of three earlier days: the classifier's
 * `persistent`. Returns the attempt ids oldest first; the last is the newest
 * miss, which the opener starts on.
 */
async function seedPersistentSkill(
  t: TC,
  scholarId: Id<"users">,
  nodeKey: string,
  itemIdFor: (index: number) => string = (index) => makeItemId(nodeKey, 1000 + index),
  domain = DOMAIN,
) {
  const now = Date.now();
  const ids: Id<"practiceAttempts">[] = [];
  await t.run(async (ctx) => {
    for (const [index, ago] of [72 * HOUR, 48 * HOUR, 24 * HOUR].entries()) {
      ids.push(
        await ctx.db.insert("practiceAttempts", {
          scholarId,
          nodeKey,
          itemId: itemIdFor(index),
          correct: false,
          domain,
          lane: "review",
          breakerEligible: true,
          createdAt: now - ago,
        }),
      );
    }
  });
  return ids;
}

async function serve(
  t: TC,
  viewerId: Id<"users">,
  scholarId: Id<"users">,
  extra: Record<string, unknown> = {},
) {
  const viewer = await asUser(t, viewerId);
  return await viewer.query(api.practiceSkills.practiceSession, {
    scholarId,
    seed: 7,
    domain: DOMAIN,
    size: 4,
    ...extra,
  });
}

type Served = Awaited<ReturnType<typeof serve>>;

/** The `opener` sidecar, present only on a run that carries one. */
function openerOf(session: Served) {
  return "opener" in session ? session.opener : undefined;
}

async function lifecycleOf(t: TC, attemptId: Id<"practiceAttempts">) {
  return (await t.run((ctx) => ctx.db.get(attemptId)))?.breakerLifecycle;
}

async function setUp() {
  const t = convexTest(schema, modules);
  await t.mutation(internal.practiceSkills.seedGraph, {});
  const scholar = await seedScholar(t);
  // Demonstrated before and now due: the skill is a review, and the run has
  // frontier work beyond it, so a rest leaves the run something to serve.
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("practiceMastery", {
      scholarId: scholar,
      skillKey: SKILL,
      domain: DOMAIN,
      repetition: 4,
      halfLifeDays: 0.5,
      lastPracticedAt: now - 24 * HOUR,
      lastAttemptAt: now - 24 * HOUR,
      frontier: false,
      source: "practice",
      updatedAt: now - 24 * HOUR,
    });
  });
  const attempts = await seedPersistentSkill(t, scholar, SKILL);
  return { t, scholar, trigger: attempts.at(-1)! };
}

async function event(
  t: TC,
  scholar: Id<"users">,
  trigger: Id<"practiceAttempts">,
  name:
    | "repair_shown"
    | "repair_unavailable"
    | "repair_started"
    | "repair_completed"
    | "coach_escalated"
    | "easy_exit"
    | "stopped",
) {
  const asScholar = await asUser(t, scholar);
  return await asScholar.mutation(api.practiceSkills.recordBreakerRecoveryLifecycle, {
    scholarId: scholar,
    triggerAttemptId: trigger,
    event: name,
  });
}

async function freshItem(t: TC, scholar: Id<"users">, trigger: Id<"practiceAttempts">, seed: number) {
  const asScholar = await asUser(t, scholar);
  return await asScholar.mutation(api.practiceSkills.breakerRecoverySession, {
    scholarId: scholar,
    triggerAttemptId: trigger,
    seed,
  });
}

describe("practiceSession — the persistent-skill opener", () => {
  test("no flag: no opener, and the run is the one an unflagged client gets", async () => {
    const { t, scholar } = await setUp();
    const unflagged = await serve(t, scholar, scholar);
    expect(openerOf(unflagged)).toBeUndefined();
    expect(await serve(t, scholar, scholar, { persistentOpener: false })).toEqual(unflagged);
    // Not rested yet (no miss this sitting): the due review is served, so the
    // rest asserted after an opener below is the opener's doing.
    expect(unflagged.items.map((item: { skillKey: string }) => item.skillKey)).toContain(SKILL);
  });

  test("flag + a pending persistent skill: the opener sidecar with the bare trigger item", async () => {
    const { t, scholar, trigger } = await setUp();
    const session = await serve(t, scholar, scholar, { persistentOpener: true });
    expect(session.items).toEqual([]);
    const opener = openerOf(session)!;
    expect(opener.episode).toMatchObject({
      entry: "persistent",
      triggerAttemptId: trigger,
      triggerNodeKey: SKILL,
      domain: DOMAIN,
      missStreak: 0,
      flow: { stage: "repair", repair: "opening", coachUsed: false },
      confirmedLifecycle: [],
    });
    const triggerRow = await t.run((ctx) => ctx.db.get(trigger));
    expect(opener.triggerItem.itemId).toBe(triggerRow!.itemId);
    expect(opener.episode.triggerItemId).toBe(triggerRow!.itemId);
    expect(opener.triggerItem.workedSteps).toBeUndefined();
    expect(opener.triggerItem.scaffoldLevel).toBeUndefined();
    // Nothing is written by the query.
    expect(await lifecycleOf(t, trigger)).toBeUndefined();
  });

  test("a mixed-domain run carries the opener too", async () => {
    const { t, scholar, trigger } = await setUp();
    const session = await serve(t, scholar, scholar, {
      persistentOpener: true,
      domain: undefined,
      domains: [DOMAIN, "fraction-arithmetic"],
    });
    expect(openerOf(session)?.episode.triggerAttemptId).toBe(trigger);
  });

  test("a scoped or stretch run never carries one", async () => {
    const { t, scholar } = await setUp();
    for (const extra of [{ skillKeys: [SKILL] }, { stretchHint: true }]) {
      const session = await serve(t, scholar, scholar, { persistentOpener: true, ...extra });
      expect(openerOf(session)).toBeUndefined();
    }
  });

  test("a run on a topic the scholar chose carries no opener", async () => {
    const { t, scholar } = await setUp();
    const strand = await t.run(async (ctx) =>
      (
        await ctx.db
          .query("knowledgeNodes")
          .withIndex("by_nodeKey", (q) => q.eq("nodeKey", SKILL))
          .first()
      )!.strand!,
    );
    const chosen = await serve(t, scholar, scholar, {
      persistentOpener: true,
      choiceHint: { domain: DOMAIN, strand },
    });
    expect(openerOf(chosen)).toBeUndefined();
    expect(chosen.items.length).toBeGreaterThan(0);
  });

  test("a run that serves placement probes carries no opener; once mapped, it does", async () => {
    const { t, scholar, trigger } = await setUp();
    const mapping = await serve(t, scholar, scholar, { persistentOpener: true, includeMapping: true });
    expect(openerOf(mapping)).toBeUndefined();
    expect(mapping.items.some((item: { lane?: string }) => item.lane === "mapping")).toBe(true);

    await t.run(async (ctx) => {
      for (const { domain } of PRACTICE_DOMAINS) {
        await ctx.db.insert("practicePlacements", {
          scholarId: scholar,
          domain,
          status: "complete",
          probesAnswered: 6,
          updatedAt: Date.now(),
        });
      }
    });
    const mapped = await serve(t, scholar, scholar, { persistentOpener: true, includeMapping: true });
    expect(openerOf(mapped)?.episode.triggerAttemptId).toBe(trigger);
  });

  test("a teacher preview gets no opener and cannot start one", async () => {
    const { t, scholar, trigger } = await setUp();
    const institutionId = await seedTestInstitution(t);
    const teacher = await seedStaffWithMembership(t, {
      institutionId,
      // Sloane Kahale, from the fictional dev cast.
      name: "Sloane Kahale",
      username: "opener_teacher",
    });
    await grantStaffAccessToScholars(t, { staffUserId: teacher, scholarIds: [scholar] });

    const preview = await serve(t, teacher, scholar, { persistentOpener: true });
    expect(openerOf(preview)).toBeUndefined();

    const asTeacher = await asUser(t, teacher);
    const result = await asTeacher.mutation(api.practiceSkills.recordBreakerRecoveryLifecycle, {
      scholarId: scholar,
      triggerAttemptId: trigger,
      event: "coach_escalated",
    });
    expect(result).toEqual({ recorded: false });
    expect(await lifecycleOf(t, trigger)).toBeUndefined();
  });

  test("the lifecycle is created on the first repair_shown", async () => {
    const { t, scholar, trigger } = await setUp();
    const result = await event(t, scholar, trigger, "repair_shown");
    expect(result.recorded).toBe(true);
    expect(result.lifecycle).toMatchObject({
      version: 2,
      entry: "persistent",
      triggerNodeKey: SKILL,
    });
    expect((await lifecycleOf(t, trigger))?.repairShownAt).toBeDefined();
  });

  test("the lifecycle is created on the first coach_escalated, with no repair stamp", async () => {
    const { t, scholar, trigger } = await setUp();
    const result = await event(t, scholar, trigger, "coach_escalated");
    expect(result.recorded).toBe(true);
    const lifecycle = await lifecycleOf(t, trigger);
    expect(lifecycle?.entry).toBe("persistent");
    expect(lifecycle?.coachEscalatedAt).toBeDefined();
  });

  test("an attempt that is not the plan's trigger cannot start an opener", async () => {
    const { t, scholar } = await setUp();
    const older = (
      await t.run((ctx) =>
        ctx.db
          .query("practiceAttempts")
          .withIndex("by_scholar_createdAt", (q) => q.eq("scholarId", scholar))
          .first(),
      )
    )!._id;
    expect(await event(t, scholar, older, "coach_escalated")).toEqual({ recorded: false });
    expect(await lifecycleOf(t, older)).toBeUndefined();
  });

  test("a reload replays the same step and the same fresh problem", async () => {
    const { t, scholar, trigger } = await setUp();
    await event(t, scholar, trigger, "coach_escalated");
    const first = await freshItem(t, scholar, trigger, 101);
    expect(first.items).toHaveLength(1);
    const freshId = first.items[0].itemId;

    const reloaded = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    expect(reloaded.episode.triggerAttemptId).toBe(trigger);
    expect(reloaded.episode.flow).toMatchObject({ stage: "fresh", coachUsed: true });
    expect(reloaded.episode.freshItemId).toBe(freshId);
    expect(reloaded.episode.confirmedLifecycle).toContain("coachEscalated");

    const again = await freshItem(t, scholar, trigger, 999);
    expect(again.items[0].itemId).toBe(freshId);
  });

  test("no easy way out before the fresh problem", async () => {
    const { t, scholar, trigger } = await setUp();
    await event(t, scholar, trigger, "coach_escalated");
    const asScholar = await asUser(t, scholar);
    await expect(
      asScholar.mutation(api.practiceSkills.breakerEasyFinishSession, {
        scholarId: scholar,
        triggerAttemptId: trigger,
        seed: 3,
      }),
    ).rejects.toThrow(/Easy finish is not available/);
    const exit = await event(t, scholar, trigger, "easy_exit");
    expect(exit.recorded).toBe(false);
    expect((await lifecycleOf(t, trigger))?.easyExitedAt).toBeUndefined();
  });

  test("activeBreakerEpisode stays null for an opener", async () => {
    const { t, scholar, trigger } = await setUp();
    await event(t, scholar, trigger, "coach_escalated");
    const asScholar = await asUser(t, scholar);
    expect(
      await asScholar.query(api.practiceSkills.activeBreakerEpisode, {
        scholarId: scholar,
        now: Date.now(),
      }),
    ).toBeNull();
  });

  async function gradeFresh(correct: boolean, dontKnow = false) {
    const { t, scholar, trigger } = await setUp();
    await event(t, scholar, trigger, "coach_escalated");
    const freshId = (await freshItem(t, scholar, trigger, 101)).items[0].itemId;
    const truth = gradeTemplateItem(freshId, "0")!.correctAnswer;
    const asScholar = await asUser(t, scholar);
    const result = await asScholar.mutation(api.practiceSkills.submitAnswer, {
      scholarId: scholar,
      itemId: freshId,
      answer: correct ? truth : `${Number(truth) + 1}`,
      breakerTriggerAttemptId: trigger,
      ...(dontKnow ? { dontKnow: true } : {}),
    });
    expect(result.correct).toBe(correct);
    return { t, scholar, trigger };
  }

  test("a missed fresh problem: no reopen this sitting, and the skill rests", async () => {
    const { t, scholar, trigger } = await gradeFresh(false);
    expect((await lifecycleOf(t, trigger))?.freshResult?.correct).toBe(false);
    const after = await serve(t, scholar, scholar, { persistentOpener: true });
    expect(openerOf(after)).toBeUndefined();
    expect(after.items.length).toBeGreaterThan(0);
    expect(after.items.map((item: { skillKey: string }) => item.skillKey)).not.toContain(SKILL);
  });

  test("'I haven't learned this yet' on the fresh problem counts as a miss", async () => {
    const { t, trigger } = await gradeFresh(false, true);
    expect((await lifecycleOf(t, trigger))?.freshResult?.correct).toBe(false);
  });

  test("a correct fresh problem settles the topic and closes the opener", async () => {
    const { t, scholar, trigger } = await gradeFresh(true);
    expect((await lifecycleOf(t, trigger))?.freshResult?.correct).toBe(true);
    const rows = await t.run((ctx) =>
      ctx.db
        .query("practiceAttempts")
        .withIndex("by_scholar_createdAt", (q) => q.eq("scholarId", scholar))
        .collect(),
    );
    expect(persistentTopics(rows, Date.now()).map((topic) => topic.nodeKey)).not.toContain(SKILL);
    const after = await serve(t, scholar, scholar, { persistentOpener: true });
    expect(openerOf(after)).toBeUndefined();
  });

  test("a stopped opener does not come back this sitting", async () => {
    const { t, scholar, trigger } = await setUp();
    await event(t, scholar, trigger, "coach_escalated");
    await event(t, scholar, trigger, "stopped");
    const after = await serve(t, scholar, scholar, { persistentOpener: true });
    expect(openerOf(after)).toBeUndefined();
    expect(after.items.map((item: { skillKey: string }) => item.skillKey)).not.toContain(SKILL);
  });

  test("one opener per sitting with two persistent skills", async () => {
    const { t, scholar, trigger } = await setUp();
    const other = await t.run(async (ctx) =>
      (
        await ctx.db
          .query("knowledgeNodes")
          .withIndex("by_domain", (q) => q.eq("domain", DOMAIN))
          .collect()
      ).find((node) => node.nodeKey !== SKILL && hasTemplate(node.nodeKey))!.nodeKey,
    );
    const otherTrigger = (await seedPersistentSkill(t, scholar, other)).at(-1)!;
    const first = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    const firstTrigger = first.episode.triggerAttemptId;
    expect([trigger, otherTrigger]).toContain(firstTrigger);
    const secondTrigger = firstTrigger === trigger ? otherTrigger : trigger;

    // Once the first has started, the second cannot start while it runs, or after it.
    await event(t, scholar, firstTrigger, "coach_escalated");
    expect(await event(t, scholar, secondTrigger, "coach_escalated")).toEqual({ recorded: false });
    const resumed = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    expect(resumed.episode.triggerAttemptId).toBe(firstTrigger);
    await event(t, scholar, firstTrigger, "stopped");
    const after = await serve(t, scholar, scholar, { persistentOpener: true });
    expect(openerOf(after)).toBeUndefined();
    expect(await lifecycleOf(t, secondTrigger)).toBeUndefined();
  });

  test("a skill missed only on stored word problems cannot be talked through: no opener", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    const nodeKey = "opener_word_problem_skill";
    const itemIds = await t.run(async (ctx) => {
      await ctx.db.insert("knowledgeNodes", {
        nodeKey,
        label: "Word problems",
        domain: DOMAIN,
        strand: "opener_strand",
        source: "practice",
      });
      const ids: string[] = [];
      for (let index = 0; index < 3; index++) {
        const id = await ctx.db.insert("practiceItems", {
          skillKey: nodeKey,
          domain: DOMAIN,
          stem: `A ferry carries ${index + 3} crates on each trip. How many after 4 trips?`,
          answerType: "integer",
          answerCanonical: String(4 * (index + 3)),
          verifierKind: "arithmetic",
          source: "generated",
          verifiedAt: Date.now(),
        });
        ids.push(`gen#${id}`);
      }
      return ids;
    });
    await seedPersistentSkill(t, scholar, nodeKey, (index) => itemIds[index]);
    const session = await serve(t, scholar, scholar, { persistentOpener: true });
    expect(openerOf(session)).toBeUndefined();
  });
});

describe("breakerRecoverySession — an opener with no fresh problem stops", () => {
  test("records stoppedAt and returns unavailable instead of throwing", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.practiceSkills.seedGraph, {});
    const scholar = await seedScholar(t);
    const trigger = (await seedPersistentSkill(t, scholar, SKILL)).at(-1)!;
    await event(t, scholar, trigger, "coach_escalated");
    // Pin the target off the graph so no item can be drawn for it.
    await t.run(async (ctx) => {
      const node = await ctx.db
        .query("knowledgeNodes")
        .withIndex("by_nodeKey", (q) => q.eq("nodeKey", SKILL))
        .first();
      await ctx.db.patch(node!._id, { domain: "opener-elsewhere" });
    });
    const result = await freshItem(t, scholar, trigger, 5);
    expect(result).toMatchObject({ items: [], unavailable: true });
    expect((await lifecycleOf(t, trigger))?.stoppedAt).toBeDefined();
    // Idempotent: the second call stays unavailable.
    expect(await freshItem(t, scholar, trigger, 6)).toMatchObject({ unavailable: true });
  });
});

describe("persistent opener — review fixes", () => {
  const skillsOf = (session: Served) =>
    session.items.map((item: { skillKey: string }) => item.skillKey);

  test("a stopped opener rests its skill on a run that sends no flag", async () => {
    const { t, scholar, trigger } = await setUp();
    await event(t, scholar, trigger, "coach_escalated");
    await event(t, scholar, trigger, "stopped");
    // No attempt was written this sitting: only the old trigger row changed.
    const unflagged = await serve(t, scholar, scholar);
    expect(skillsOf(unflagged)).not.toContain(SKILL);
    expect(unflagged.items.length).toBeGreaterThan(0);
  });

  test("an unmapped domain with nothing to probe does not hold the opener back", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    await t.run(async (ctx) => {
      // A grade-3 scholar is owed fraction mapping, and a fraction node is
      // seeded (so "an unmapped domain exists"), but it has no template and no
      // item, so the mapping band has nothing to probe; whole-number is mapped.
      await ctx.db.patch(scholar, { gradeLevel: "3" });
      await ctx.db.insert("knowledgeNodes", {
        nodeKey: "opener_unprobeable_fraction_node",
        label: "No items yet",
        domain: "fraction-arithmetic",
        strand: "fractions",
        grade: "3",
        source: "practice",
      });
      await ctx.db.insert("knowledgeNodes", {
        nodeKey: SKILL,
        label: "Counting to 10",
        domain: DOMAIN,
        strand: "counting",
        source: "practice",
      });
      await ctx.db.insert("practicePlacements", {
        scholarId: scholar,
        domain: DOMAIN,
        status: "complete",
        probesAnswered: 6,
        updatedAt: Date.now(),
      });
    });
    const trigger = (await seedPersistentSkill(t, scholar, SKILL)).at(-1)!;
    const session = await serve(t, scholar, scholar, { persistentOpener: true, includeMapping: true });
    expect(openerOf(session)?.episode.triggerAttemptId).toBe(trigger);
  });

  test("a pending opener restores no rung from an earlier sitting; a resumed one only its own", async () => {
    const { t, scholar, trigger } = await setUp();
    const itemId = (await t.run((ctx) => ctx.db.get(trigger)))!.itemId!;
    await t.run((ctx) =>
      ctx.db.insert("practiceHintReveals", {
        scholarId: scholar,
        itemId,
        maxStepServed: 2,
        createdAt: Date.now() - 24 * HOUR,
      }),
    );
    const pending = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    expect(pending.episode.repairStepIndex).toBeUndefined();

    await event(t, scholar, trigger, "repair_shown");
    const resumedOld = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    expect(resumedOld.episode.repairStepIndex).toBeUndefined();

    await t.run((ctx) =>
      ctx.db.insert("practiceHintReveals", {
        scholarId: scholar,
        itemId,
        maxStepServed: 0,
        createdAt: Date.now(),
      }),
    );
    const resumed = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    expect(resumed.episode.repairStepIndex).toBe(0);
  });

  test("a reload restores the step the client served just BEFORE it recorded repair_shown", async () => {
    // The client order: serve the worked step, then record repair_shown, which
    // creates the lifecycle. The reveal row is therefore older than the write.
    const { t, scholar, trigger } = await setUp();
    const itemId = (await t.run((ctx) => ctx.db.get(trigger)))!.itemId!;
    // An earlier sitting's rung on the same item: never this opener's.
    await t.run((ctx) =>
      ctx.db.insert("practiceHintReveals", {
        scholarId: scholar,
        itemId,
        maxStepServed: 2,
        createdAt: Date.now() - 24 * HOUR,
      }),
    );
    const servedAt = Date.now() - 180;
    await t.run((ctx) =>
      ctx.db.insert("practiceHintReveals", {
        scholarId: scholar,
        itemId,
        maxStepServed: 0,
        createdAt: servedAt,
      }),
    );
    await event(t, scholar, trigger, "repair_shown");
    expect((await lifecycleOf(t, trigger))!.triggeredAt).toBe(servedAt);
    const reloaded = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    expect(reloaded.episode.flow).toMatchObject({ stage: "repair", repair: "open" });
    expect(reloaded.episode.repairStepIndex).toBe(0);
  });

  test("a first event other than repair_shown starts the opener at that write", async () => {
    const { t, scholar, trigger } = await setUp();
    const itemId = (await t.run((ctx) => ctx.db.get(trigger)))!.itemId!;
    await t.run((ctx) =>
      ctx.db.insert("practiceHintReveals", {
        scholarId: scholar,
        itemId,
        maxStepServed: 0,
        createdAt: Date.now() - 180,
      }),
    );
    const before = Date.now();
    await event(t, scholar, trigger, "coach_escalated");
    expect((await lifecycleOf(t, trigger))!.triggeredAt).toBeGreaterThanOrEqual(before);
  });

  test("episode times are live for a pending, an in-sitting and a resumed opener", async () => {
    const { t, scholar, trigger } = await setUp();
    const before = Date.now();
    const pending = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    expect(pending.episode.lastActivityAt).toBeGreaterThanOrEqual(before);
    expect(pending.episode.expiresAt).toBeGreaterThan(Date.now());

    await event(t, scholar, trigger, "coach_escalated");
    const coachAt = (await lifecycleOf(t, trigger))!.coachEscalatedAt!;
    const inSitting = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    expect(inSitting.episode.lastActivityAt).toBe(coachAt);

    // Left under way yesterday: resumed now, live from now.
    const yesterday = Date.now() - 20 * HOUR;
    await t.run((ctx) =>
      ctx.db.patch(trigger, {
        breakerLifecycle: {
          version: 2,
          entry: "persistent",
          triggerNodeKey: SKILL,
          triggeredAt: yesterday,
          coachEscalatedAt: yesterday,
        },
      }),
    );
    const resumed = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    expect(resumed.episode.triggerAttemptId).toBe(trigger);
    expect(resumed.episode.lastActivityAt).toBeGreaterThan(yesterday + 19 * HOUR);
    expect(resumed.episode.expiresAt).toBeGreaterThan(Date.now());
  });

  test("resume yesterday's opener, finish it, reload: no second opener this sitting", async () => {
    const { t, scholar, trigger } = await setUp();
    const other = await t.run(async (ctx) =>
      (
        await ctx.db
          .query("knowledgeNodes")
          .withIndex("by_domain", (q) => q.eq("domain", DOMAIN))
          .collect()
      ).find((node) => node.nodeKey !== SKILL && hasTemplate(node.nodeKey))!.nodeKey,
    );
    await seedPersistentSkill(t, scholar, other);
    const yesterday = Date.now() - 20 * HOUR;
    await t.run((ctx) =>
      ctx.db.patch(trigger, {
        breakerLifecycle: {
          version: 2,
          entry: "persistent",
          triggerNodeKey: SKILL,
          triggeredAt: yesterday,
          coachEscalatedAt: yesterday,
        },
      }),
    );
    const resumed = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    expect(resumed.episode.triggerAttemptId).toBe(trigger);
    await event(t, scholar, trigger, "stopped");
    expect(openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))).toBeUndefined();
  });

  test("/practice-handoff honours the persistent framing only for an opener under way", async () => {
    const { t, scholar, trigger } = await setUp();
    const itemId = (await t.run((ctx) => ctx.db.get(trigger)))!.itemId!;
    const allowed = (id: string) =>
      t.query(internal.practiceSkills.persistentHandoffAllowed, { scholarId: scholar, itemId: id });
    expect(await allowed(itemId)).toBe(false);
    await event(t, scholar, trigger, "coach_escalated");
    expect(await allowed(itemId)).toBe(true);
    expect(await allowed(makeItemId(SKILL, 424242))).toBe(false);
    await event(t, scholar, trigger, "stopped");
    expect(await allowed(itemId)).toBe(false);
  });
});

describe("persistent opener — adversarial review fixes", () => {
  async function deadStoredItemId(t: TC) {
    return await t.run(async (ctx) => {
      const id = await ctx.db.insert("practiceItems", {
        skillKey: SKILL,
        domain: DOMAIN,
        stem: "A retired problem.",
        answerType: "integer",
        answerCanonical: "3",
        verifierKind: "arithmetic",
        source: "generated",
        verifiedAt: Date.now(),
      });
      await ctx.db.delete(id);
      return `gen#${id}`;
    });
  }

  test("an opener whose pinned fresh problem no longer resolves stops instead of throwing", async () => {
    const { t, scholar, trigger } = await setUp();
    await event(t, scholar, trigger, "coach_escalated");
    const dead = await deadStoredItemId(t);
    await t.run(async (ctx) => {
      const lifecycle = (await ctx.db.get(trigger))!.breakerLifecycle!;
      await ctx.db.patch(trigger, { breakerLifecycle: { ...lifecycle, freshItemId: dead } });
    });
    expect(await freshItem(t, scholar, trigger, 7)).toMatchObject({ items: [], unavailable: true });
    expect((await lifecycleOf(t, trigger))?.stoppedAt).toBeDefined();
    expect(openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))).toBeUndefined();
  });

  test("a step-in whose pinned fresh problem no longer resolves still throws", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    const dead = await deadStoredItemId(t);
    const now = Date.now();
    const trigger = await t.run((ctx) =>
      ctx.db.insert("practiceAttempts", {
        scholarId: scholar,
        nodeKey: SKILL,
        itemId: makeItemId(SKILL, 1),
        correct: false,
        domain: DOMAIN,
        lane: "review",
        breakerEligible: true,
        createdAt: now,
        breakerLifecycle: {
          version: 2,
          triggerNodeKey: SKILL,
          triggeredAt: now,
          coachEscalatedAt: now,
          freshItemId: dead,
        },
      }),
    );
    await expect(freshItem(t, scholar, trigger, 7)).rejects.toThrow();
  });

  test("an in-progress opener with a dead trigger item does not block another skill's opener", async () => {
    const { t, scholar, trigger } = await setUp();
    const other = await t.run(async (ctx) =>
      (
        await ctx.db
          .query("knowledgeNodes")
          .withIndex("by_domain", (q) => q.eq("domain", DOMAIN))
          .collect()
      ).find((node) => node.nodeKey !== SKILL && hasTemplate(node.nodeKey))!.nodeKey,
    );
    const otherTrigger = (await seedPersistentSkill(t, scholar, other)).at(-1)!;
    const dead = await deadStoredItemId(t);
    const yesterday = Date.now() - 20 * HOUR;
    await t.run((ctx) =>
      ctx.db.patch(trigger, {
        itemId: dead,
        breakerLifecycle: {
          version: 2,
          entry: "persistent",
          triggerNodeKey: SKILL,
          triggeredAt: yesterday,
          coachEscalatedAt: yesterday,
        },
      }),
    );
    const session = await serve(t, scholar, scholar, { persistentOpener: true });
    expect(openerOf(session)?.episode.triggerAttemptId).toBe(otherTrigger);
  });

  test("only repair_shown, repair_unavailable, coach_escalated or stopped can start an opener", async () => {
    for (const first of ["repair_started", "repair_completed"] as const) {
      const { t, scholar, trigger } = await setUp();
      expect(await event(t, scholar, trigger, first)).toEqual({ recorded: false });
      expect(await lifecycleOf(t, trigger)).toBeUndefined();
      // The opener is still offered: nothing was spent.
      const session = await serve(t, scholar, scholar, { persistentOpener: true });
      expect(openerOf(session)?.episode.triggerAttemptId).toBe(trigger);
    }
    const { t, scholar, trigger } = await setUp();
    expect((await event(t, scholar, trigger, "repair_unavailable")).recorded).toBe(true);
    expect((await lifecycleOf(t, trigger))?.entry).toBe("persistent");
  });

  test("Keep practicing after a first write that never landed records the stop, so the opener does not come back", async () => {
    // The scholar saw the opener, its first write (repair_shown) failed, and
    // they chose Keep practicing: the client sends `stopped` first.
    const { t, scholar, trigger } = await setUp();
    expect((await event(t, scholar, trigger, "stopped")).recorded).toBe(true);
    const lifecycle = await lifecycleOf(t, trigger);
    expect(lifecycle).toMatchObject({ entry: "persistent" });
    expect(lifecycle?.stoppedAt).toBeDefined();
    expect(openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))).toBeUndefined();
    // The failed write's retry lands later: the opener stays over.
    expect((await event(t, scholar, trigger, "repair_shown")).recorded).toBe(true);
    expect((await lifecycleOf(t, trigger))?.stoppedAt).toBeDefined();
    expect(openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))).toBeUndefined();
  });
});

describe("/practice-handoff — the opener's last turn", () => {
  async function lastTurn(modelText: string, modelError?: Error) {
    const { t, scholar, trigger } = await setUp();
    const itemId = (await t.run((ctx) => ctx.db.get(trigger)))!.itemId!;
    await event(t, scholar, trigger, "coach_escalated");
    process.env.ANTHROPIC_API_KEY = "test-key";
    modelCreate.mockReset();
    if (modelError) modelCreate.mockRejectedValue(modelError);
    else
      modelCreate.mockResolvedValue({
        content: [{ type: "text", text: modelText }],
        usage: { input_tokens: 10, output_tokens: 5 },
      });
    const asScholar = await asUser(t, scholar);
    const res = await asScholar.fetch("/practice-handoff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemId,
        entryMode: "persistent",
        wrongAnswers: [],
        // The opener line plus two exchanges: this reply is the last one.
        messages: [
          { role: "assistant", content: "This one was tricky last time. Let's look at it together." },
          { role: "user", content: "idk" },
          { role: "assistant", content: "What part feels hardest?" },
          { role: "user", content: "the big number" },
          { role: "assistant", content: "Big numbers can be split into friendlier pieces." },
          { role: "user", content: "is this chat private" },
        ],
      }),
    });
    const body = (await res.json()) as { reply: string; ended: boolean };
    const stored = await t.run((ctx) => ctx.db.query("handoffTranscripts").collect());
    return { body, stored, system: handoffCalls()[0]?.[0]?.system as string | undefined };
  }

  test("one tiny classification call; the scholar sees the label's fixed sentence, stored as shown", async () => {
    const { body, stored, system } = await lastTurn("PRIVACY");
    expect(handoffCalls()).toHaveLength(1);
    expect(handoffCalls()[0]![0].max_tokens).toBe(PERSISTENT_LAST_TURN_MAX_TOKENS);
    // Thinking would spend the whole label budget and return no text.
    expect(handoffCalls()[0]![0].thinking).toEqual({ type: "disabled" });
    expect(system?.startsWith("## This is the LAST turn: reply with exactly one word")).toBe(true);
    expect(body.ended).toBe(true);
    expect(body.reply).toBe(`${PERSISTENT_PRIVACY_ANSWER} ${PERSISTENT_CLOSING_LINE}`);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.transcript.at(-1)).toEqual({ role: "assistant", content: body.reply });
    expect(stored[0]!.promptVersion).toBe(PERSISTENT_HANDOFF_PROMPT_VERSION);
  });

  test("model prose is never shown on the last turn, even with an allowed word in it", async () => {
    const { body } = await lastTurn(
      "No part of that — your teacher can see your practice. Now, what's your first move?",
    );
    expect(body.reply).toBe(PERSISTENT_CLOSING_LINE);
  });

  test("a model error on the last turn still ends on the closing line", async () => {
    const { body } = await lastTurn("unused", new Error("400 thinking not supported"));
    expect(body.ended).toBe(true);
    expect(body.reply).toBe(PERSISTENT_CLOSING_LINE);
  });

  test("an empty model reply gets the closing line, never the fallback's question", async () => {
    const { body } = await lastTurn("");
    expect(body.reply).toBe(PERSISTENT_CLOSING_LINE);
    expect(body.reply).not.toBe(HANDOFF_EMPTY_FALLBACK);
  });

  test("an opener request whose opener is over ends with the closing line, no other prompt", async () => {
    const { t, scholar, trigger } = await setUp();
    const itemId = (await t.run((ctx) => ctx.db.get(trigger)))!.itemId!;
    await event(t, scholar, trigger, "coach_escalated");
    await event(t, scholar, trigger, "stopped");
    process.env.ANTHROPIC_API_KEY = "test-key";
    modelCreate.mockReset();
    const asScholar = await asUser(t, scholar);
    const res = await asScholar.fetch("/practice-handoff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemId,
        entryMode: "persistent",
        wrongAnswers: [],
        messages: [
          { role: "assistant", content: "This one was tricky last time. Let's look at it together." },
          { role: "user", content: "i think 240" },
        ],
      }),
    });
    expect(await res.json()).toEqual({ reply: PERSISTENT_CLOSING_LINE, ended: true });
    expect(modelCreate).not.toHaveBeenCalled();
  });

  test("a check that throws keeps the chat open with the usual error: no end, no model call", async () => {
    const { t, scholar, trigger } = await setUp();
    const itemId = (await t.run((ctx) => ctx.db.get(trigger)))!.itemId!;
    await event(t, scholar, trigger, "coach_escalated");
    process.env.ANTHROPIC_API_KEY = "test-key";
    modelCreate.mockReset();
    const asScholar = await asUser(t, scholar);
    allowedCheck.throws = true;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await asScholar.fetch("/practice-handoff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemId,
          entryMode: "persistent",
          wrongAnswers: [],
          messages: [
            { role: "assistant", content: "This one was tricky last time. Let's look at it together." },
            { role: "user", content: "i think 240" },
          ],
        }),
      });
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toEqual({ error: "Something hiccuped — give it another go →" });
      expect(body.ended).toBeUndefined();
      expect(body.reply).toBeUndefined();
      expect(modelCreate).not.toHaveBeenCalled();
      // The client reads it as an error: the chat stays open on its line.
      expect(handoffTurnOutcome(body)).toEqual({
        kind: "error",
        error: "Something hiccuped — give it another go →",
      });
    } finally {
      allowedCheck.throws = false;
      consoleError.mockRestore();
    }
    // The resend, once the blip passes, is answered under the opener's framing.
    modelCreate.mockResolvedValue({
      content: [{ type: "text", text: "What made you start with 240?" }],
      usage: { input_tokens: 10, output_tokens: 5 },
    });
    const retry = await asScholar.fetch("/practice-handoff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemId,
        entryMode: "persistent",
        wrongAnswers: [],
        messages: [
          { role: "assistant", content: "This one was tricky last time. Let's look at it together." },
          { role: "user", content: "i think 240" },
        ],
      }),
    });
    expect(await retry.json()).toEqual({ reply: "What made you start with 240?", ended: false });
    expect(handoffCalls()[0]![0].system).toContain("Rabbithole brought this\nproblem back first");
  });
});

describe("practiceSession — openers the scholar left on this mount", () => {
  async function otherPersistentSkill(t: TC, scholar: Id<"users">) {
    const other = await t.run(async (ctx) =>
      (
        await ctx.db
          .query("knowledgeNodes")
          .withIndex("by_domain", (q) => q.eq("domain", DOMAIN))
          .collect()
      ).find((node) => node.nodeKey !== SKILL && hasTemplate(node.nodeKey))!.nodeKey,
    );
    return (await seedPersistentSkill(t, scholar, other)).at(-1)!;
  }

  test("an excluded opener is not offered; the day's run is served instead", async () => {
    const { t, scholar, trigger } = await setUp();
    const session = await serve(t, scholar, scholar, {
      persistentOpener: true,
      declinedOpenerTriggerIds: [trigger],
    });
    expect(openerOf(session)).toBeUndefined();
    expect(session.items.length).toBeGreaterThan(0);
  });

  test("another pending opener is still offered", async () => {
    const { t, scholar, trigger } = await setUp();
    const otherTrigger = await otherPersistentSkill(t, scholar);
    const first = openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))!;
    const declined = first.episode.triggerAttemptId;
    const expected = declined === trigger ? otherTrigger : trigger;
    const next = await serve(t, scholar, scholar, {
      persistentOpener: true,
      declinedOpenerTriggerIds: [declined],
    });
    expect(openerOf(next)?.episode.triggerAttemptId).toBe(expected);
  });

  test("an opener left mid-way whose stop never landed is not served again", async () => {
    const { t, scholar, trigger } = await setUp();
    await event(t, scholar, trigger, "coach_escalated");
    expect(openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))?.episode.triggerAttemptId).toBe(
      trigger,
    );
    const session = await serve(t, scholar, scholar, {
      persistentOpener: true,
      declinedOpenerTriggerIds: [trigger],
    });
    expect(openerOf(session)).toBeUndefined();
  });

  test("an id that is not the caller's is ignored", async () => {
    const { t, scholar, trigger } = await setUp();
    const stranger = await seedScholar(t);
    const foreign = (await seedPersistentSkill(t, stranger, SKILL)).at(-1)!;
    const session = await serve(t, scholar, scholar, {
      persistentOpener: true,
      declinedOpenerTriggerIds: [foreign],
    });
    expect(openerOf(session)?.episode.triggerAttemptId).toBe(trigger);
    // The stranger's own opener is untouched by it, too.
    expect(await lifecycleOf(t, foreign)).toBeUndefined();
  });

  test("without the argument, the opener is offered as before", async () => {
    const { t, scholar, trigger } = await setUp();
    expect(openerOf(await serve(t, scholar, scholar, { persistentOpener: true }))?.episode.triggerAttemptId).toBe(
      trigger,
    );
  });
});

describe("submitAnswer — a fresh answer replayed after its episode moved on", () => {
  // An offline answer drains from the device outbox later. If the episode
  // ended in between, the answer must be recorded, never thrown: a throw
  // blocks every later answer queued on that device, for good.
  async function openerWithFresh() {
    const { t, scholar, trigger } = await setUp();
    await event(t, scholar, trigger, "coach_escalated");
    const freshId = (await freshItem(t, scholar, trigger, 101)).items[0].itemId;
    const truth = gradeTemplateItem(freshId, "0")!.correctAnswer;
    return { t, scholar, trigger, freshId, truth, asScholar: await asUser(t, scholar) };
  }

  test("after the opener was stopped: recorded as an ordinary attempt", async () => {
    const { t, scholar, trigger, freshId, truth, asScholar } = await openerWithFresh();
    await event(t, scholar, trigger, "stopped");
    const result = await asScholar.mutation(api.practiceSkills.submitAnswer, {
      scholarId: scholar,
      itemId: freshId,
      answer: truth,
      breakerTriggerAttemptId: trigger,
      clientEventId: "evt-offline-fresh",
    });
    expect(result.correct).toBe(true);
    expect(result.breakerRecoveryVerified).toBeUndefined();
    expect((await lifecycleOf(t, trigger))?.freshResult).toBeUndefined();
    const rows = await t.run((ctx) =>
      ctx.db
        .query("practiceAttempts")
        .withIndex("by_scholar_client_event", (q) =>
          q.eq("scholarId", scholar).eq("clientEventId", "evt-offline-fresh"),
        )
        .collect(),
    );
    expect(rows).toHaveLength(1);
  });

  test("an ended episode does not excuse a wrong problem: it still throws", async () => {
    const { t, scholar, trigger, asScholar } = await openerWithFresh();
    await event(t, scholar, trigger, "stopped");
    const otherItem = makeItemId(SKILL, 777);
    await expect(
      asScholar.mutation(api.practiceSkills.submitAnswer, {
        scholarId: scholar,
        itemId: otherItem,
        answer: gradeTemplateItem(otherItem, "0")!.correctAnswer,
        breakerTriggerAttemptId: trigger,
        clientEventId: "evt-forged-after-stop",
      }),
    ).rejects.toThrow("Breaker recovery context is invalid");
  });

  test("after the same fresh problem was already graded (another device): recorded, not thrown", async () => {
    const { t, scholar, trigger, freshId, truth, asScholar } = await openerWithFresh();
    await asScholar.mutation(api.practiceSkills.submitAnswer, {
      scholarId: scholar,
      itemId: freshId,
      answer: `${Number(truth) + 1}`,
      breakerTriggerAttemptId: trigger,
      clientEventId: "evt-online",
    });
    expect((await lifecycleOf(t, trigger))?.freshResult?.correct).toBe(false);
    const replay = await asScholar.mutation(api.practiceSkills.submitAnswer, {
      scholarId: scholar,
      itemId: freshId,
      answer: truth,
      breakerTriggerAttemptId: trigger,
      clientEventId: "evt-offline",
    });
    expect(replay.correct).toBe(true);
    // The first grade stands.
    expect((await lifecycleOf(t, trigger))?.freshResult?.correct).toBe(false);
  });

  test("a correct answer to an ended opener's fresh problem on a cold node is recorded unassisted", async () => {
    // The fresh problem is always served bare (stripRecoveryScaffolds), so a
    // replay that lost its link must not be graded as a scaffolded completion
    // just because the node is cold (the trigger miss, nothing taught since).
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    const skill = "add_subtract_unlike";
    const now = Date.now();
    const freshId = makeItemId(skill, 4242);
    const trigger = await t.run(async (ctx) => {
      await ctx.db.insert("knowledgeNodes", {
        nodeKey: skill,
        label: "Unlike fractions",
        domain: WHOLE_NUMBER_ARITHMETIC_DOMAIN,
        strand: "fractions",
        source: "practice",
      });
      await ctx.db.insert("practiceMastery", {
        scholarId: scholar,
        skillKey: skill,
        domain: WHOLE_NUMBER_ARITHMETIC_DOMAIN,
        repetition: 4,
        halfLifeDays: 1,
        frontier: false,
        source: "practice",
        updatedAt: now - HOUR,
      });
      return await ctx.db.insert("practiceAttempts", {
        scholarId: scholar,
        nodeKey: skill,
        itemId: makeItemId(skill, 1),
        correct: false,
        domain: WHOLE_NUMBER_ARITHMETIC_DOMAIN,
        lane: "review",
        breakerEligible: true,
        createdAt: now - HOUR,
        breakerLifecycle: {
          version: 2,
          entry: "persistent",
          triggerNodeKey: skill,
          triggeredAt: now - 30 * 60_000,
          coachEscalatedAt: now - 20 * 60_000,
          freshItemId: freshId,
          freshIssuedAt: now - 15 * 60_000,
          stoppedAt: now - 10 * 60_000,
        },
      });
    });
    const asScholar = await asUser(t, scholar);
    const truth = gradeTemplateItem(freshId, "0")!.correctAnswer;
    const result = await asScholar.mutation(api.practiceSkills.submitAnswer, {
      scholarId: scholar,
      itemId: freshId,
      answer: truth,
      breakerTriggerAttemptId: trigger,
      clientEventId: "evt-cold-fresh",
    });
    expect(result.correct).toBe(true);
    expect(result.breakerRecoveryVerified).toBeUndefined();
    const mastery = await t.run((ctx) =>
      ctx.db
        .query("practiceMastery")
        .withIndex("by_scholar_skill", (q) => q.eq("scholarId", scholar).eq("skillKey", skill))
        .first(),
    );
    expect(mastery?.source).toBe("practice");
  });

  test("a three-miss step-in's fresh answer replayed after its episode expired is still accepted", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.practiceSkills.seedGraph, {});
    const scholar = await seedScholar(t);
    const longAgo = Date.now() - 3 * 24 * HOUR;
    const freshId = makeItemId(SKILL, 2024);
    const trigger = await t.run((ctx) =>
      ctx.db.insert("practiceAttempts", {
        scholarId: scholar,
        nodeKey: SKILL,
        itemId: makeItemId(SKILL, 1),
        correct: false,
        domain: DOMAIN,
        lane: "review",
        breakerEligible: true,
        createdAt: longAgo,
        breakerLifecycle: {
          version: 2,
          triggerNodeKey: SKILL,
          triggeredAt: longAgo,
          coachEscalatedAt: longAgo,
          freshItemId: freshId,
          freshIssuedAt: longAgo,
        },
      }),
    );
    const asScholar = await asUser(t, scholar);
    const truth = gradeTemplateItem(freshId, "0")!.correctAnswer;
    const result = await asScholar.mutation(api.practiceSkills.submitAnswer, {
      scholarId: scholar,
      itemId: freshId,
      answer: truth,
      breakerTriggerAttemptId: trigger,
    });
    expect(result.correct).toBe(true);
    // And once graded, a second replay is recorded, not thrown.
    await expect(
      asScholar.mutation(api.practiceSkills.submitAnswer, {
        scholarId: scholar,
        itemId: freshId,
        answer: truth,
        breakerTriggerAttemptId: trigger,
        clientEventId: "evt-second-device",
      }),
    ).resolves.toMatchObject({ correct: true });
  });
});
