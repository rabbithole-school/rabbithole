/**
 * practiceSession rests a skill that is not landing for the rest of the
 * sitting (lib/practice/restedSkills.ts): persistent over 14 days AND missed in
 * the sitting in progress → not served again until the next sitting gap.
 * Exempt: the mapping band (placement's measurement) and a teacher-assigned
 * problem set. A run left empty only by the rest serves the rested skill.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { FLUENT_REPS } from "../lib/practice/scheduler";
import { SPIRAL_GAP_MS } from "../lib/practice/spiralBreaker";
import { hasTemplate } from "../lib/practice/templates";
import { insertAssignmentWithSchedule } from "./scheduleFixtures";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const DOMAIN = "whole-number-arithmetic";
const RESTED = "rest_target_skill";
const OTHER = "rest_other_skill";
const HOUR = 3_600_000;
const MINUTE = 60_000;

type T = ReturnType<typeof convexTest>;

async function seedScholar(t: T) {
  // Oliver Stone, from the fictional dev cast (convex/seed/devPersonas.ts).
  return await t.run(async (ctx) =>
    ctx.db.insert("users", {
      name: "Oliver Stone",
      username: "oliver_stone",
      role: "scholar",
    }),
  );
}

async function asUser(t: T, userId: Id<"users">) {
  const sessionId = await t.run(async (ctx) => {
    const session: Omit<Doc<"authSessions">, "_id" | "_creationTime"> = {
      userId,
      expirationTime: Date.now() + HOUR,
    };
    return ctx.db.insert("authSessions", session);
  });
  return t.withIdentity({
    subject: `${userId}|${sessionId}`,
    issuer: "https://convex.dev",
  });
}

/** Two skills on separate strands, each with one stored, verified item. */
async function seedSkills(
  t: T,
  keys: readonly string[] = [RESTED, OTHER],
  domainOf: (nodeKey: string) => string = () => DOMAIN,
) {
  await t.run(async (ctx) => {
    for (const [i, nodeKey] of keys.entries()) {
      const domain = domainOf(nodeKey);
      await ctx.db.insert("knowledgeNodes", {
        nodeKey,
        label: `Rest test skill ${i}`,
        domain,
        strand: `strand_${i}`,
        source: "practice",
      });
      await ctx.db.insert("practiceItems", {
        skillKey: nodeKey,
        domain,
        stem: `What is ${i + 2} + ${i + 3}?`,
        answerType: "integer",
        answerCanonical: String(2 * i + 5),
        verifierKind: "arithmetic",
        source: "generated",
        verifiedAt: Date.now(),
      });
    }
  });
}

/**
 * The rested skill is a demonstrated, fluent, long-unpracticed review — the
 * most-decayed due review, which the scheduler would put first — and the
 * classifier's `persistent`: a counted miss on each of three earlier days,
 * then one more miss `lastMissAgoMs` ago.
 */
async function seedPersistentMisses(
  t: T,
  scholarId: Id<"users">,
  lastMissAgoMs: number,
) {
  const now = Date.now();
  await t.run(async (ctx) => {
    await ctx.db.insert("practiceMastery", {
      scholarId,
      skillKey: RESTED,
      domain: DOMAIN,
      repetition: FLUENT_REPS,
      halfLifeDays: 0.5,
      lastPracticedAt: now - 3 * 24 * HOUR,
      lastAttemptAt: now - lastMissAgoMs,
      frontier: false,
      source: "practice",
      updatedAt: now - lastMissAgoMs,
    });
    for (const ago of [72 * HOUR, 48 * HOUR, 24 * HOUR, lastMissAgoMs]) {
      await ctx.db.insert("practiceAttempts", {
        scholarId,
        nodeKey: RESTED,
        domain: DOMAIN,
        correct: false,
        lane: "review",
        breakerEligible: true,
        createdAt: now - ago,
      });
    }
  });
}

async function servedKeys(
  t: T,
  scholarId: Id<"users">,
  extra: Record<string, unknown> = {},
) {
  const asScholar = await asUser(t, scholarId);
  const session = await asScholar.query(api.practiceSkills.practiceSession, {
    scholarId,
    seed: 7,
    domain: DOMAIN,
    size: 4,
    ...extra,
  });
  return session.items.map((item: { skillKey: string }) => item.skillKey);
}

describe("practiceSession — a skill that is not landing rests for the sitting", () => {
  test("a persistent skill missed 10 minutes ago is not served", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    await seedSkills(t);
    await seedPersistentMisses(t, scholar, 10 * MINUTE);

    const keys = await servedKeys(t, scholar);
    expect(keys).not.toContain(RESTED);
    expect(keys).toContain(OTHER);
  });

  test("the same skill IS served once the last attempt is 31 minutes old", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    await seedSkills(t);
    await seedPersistentMisses(t, scholar, SPIRAL_GAP_MS + MINUTE);

    expect(await servedKeys(t, scholar)).toContain(RESTED);
  });

  test("a run left empty only by the rest serves the rested skill", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    await seedSkills(t, [RESTED]);
    await seedPersistentMisses(t, scholar, 10 * MINUTE);

    expect(await servedKeys(t, scholar)).toContain(RESTED);
  });

  test("a mixed-domain run rests it too", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    await seedSkills(t, [RESTED, OTHER], (key) =>
      key === OTHER ? "fraction-arithmetic" : DOMAIN,
    );
    await seedPersistentMisses(t, scholar, 10 * MINUTE);

    const mixed = { domain: undefined, domains: [DOMAIN, "fraction-arithmetic"] };
    const keys = await servedKeys(t, scholar, mixed);
    expect(keys).not.toContain(RESTED);
    expect(keys).toContain(OTHER);

    const later = convexTest(schema, modules);
    const laterScholar = await seedScholar(later);
    await seedSkills(later, [RESTED, OTHER], (key) =>
      key === OTHER ? "fraction-arithmetic" : DOMAIN,
    );
    await seedPersistentMisses(later, laterScholar, SPIRAL_GAP_MS + MINUTE);
    expect(await servedKeys(later, laterScholar, mixed)).toContain(RESTED);
  });

  test("a scoped request rests the skill when the scope has other work, else serves it", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    await seedSkills(t);
    await seedPersistentMisses(t, scholar, 10 * MINUTE);

    const both = await servedKeys(t, scholar, { skillKeys: [RESTED, OTHER] });
    expect(both).not.toContain(RESTED);
    expect(both).toContain(OTHER);
    // Exactly the rested skill: resting it would leave nothing, so it serves.
    const only = await servedKeys(t, scholar, { skillKeys: [RESTED] });
    expect(only.length).toBeGreaterThan(0);
    expect(only.every((key: string) => key === RESTED)).toBe(true);
  });

  test("a scoped request whose other skills cannot serve keeps the rested skill", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    await seedSkills(t, [RESTED]);
    await seedPersistentMisses(t, scholar, 10 * MINUTE);
    const unservable = "rest_unservable_skill";
    await t.run(async (ctx) => {
      await ctx.db.insert("knowledgeNodes", {
        nodeKey: unservable,
        label: "No items yet",
        domain: DOMAIN,
        strand: "strand_x",
        source: "practice",
      });
    });

    const keys = await servedKeys(t, scholar, {
      skillKeys: [RESTED, unservable],
    });
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((key: string) => key === RESTED)).toBe(true);
  });

  test("a rested fluent skill stays out of Go deeper, including the composed run", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    await seedSkills(t);
    await seedPersistentMisses(t, scholar, 10 * MINUTE);
    const now = Date.now();
    await t.run(async (ctx) => {
      // OTHER is fluent and fresh, so every skill is access-proven: "Go
      // deeper" becomes the run's continuation (autoGoDeeper).
      await ctx.db.insert("practiceMastery", {
        scholarId: scholar,
        skillKey: OTHER,
        domain: DOMAIN,
        repetition: FLUENT_REPS,
        halfLifeDays: 60,
        lastPracticedAt: now,
        lastAttemptAt: now - 2 * HOUR,
        frontier: false,
        source: "practice",
        updatedAt: now - 2 * HOUR,
      });
      for (const skillKey of [RESTED, OTHER]) {
        await ctx.db.insert("practiceItems", {
          skillKey,
          domain: DOMAIN,
          stem: `A deeper puzzle about ${skillKey}.`,
          answerType: "integer",
          answerCanonical: "7",
          verifierKind: "arithmetic",
          tier: "stretch",
          technique: "structure",
          source: "authored",
          verifiedAt: now,
        });
      }
    });

    const asScholar = await asUser(t, scholar);
    const session = await asScholar.query(api.practiceSkills.practiceSession, {
      scholarId: scholar,
      seed: 7,
      domain: DOMAIN,
      size: 4,
    });
    const items = session.items as { skillKey: string; lane?: string }[];
    expect(items.map((item) => [item.skillKey, item.lane])).toEqual([
      [OTHER, "stretch"],
    ]);
    expect(
      (session.stretch as { skillKey: string }[]).map((item) => item.skillKey),
    ).not.toContain(RESTED);
  });

  test("a teacher-assigned problem set still serves it", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    await seedSkills(t);
    await seedPersistentMisses(t, scholar, 10 * MINUTE);
    const targetSkillKeys = [RESTED, OTHER];
    const activityId = await t.run(async (ctx) => {
      const unitId = await ctx.db.insert("units", {
        teacherId: scholar,
        title: "Assigned practice",
        isActive: true,
      });
      const lessonId = await ctx.db.insert("lessons", {
        unitId,
        title: "Problem set lesson",
        order: 0,
      });
      const activityId = await ctx.db.insert("activities", {
        lessonId,
        title: "Assigned problem set",
        kind: "problem_set",
        order: 0,
        problemSet: { domain: DOMAIN, targetSkillKeys },
      });
      await insertAssignmentWithSchedule(ctx, {
        teacherId: scholar,
        unitId,
        scholarIds: [scholar],
        startedAt: Date.now(),
        selfPaced: true,
        activitySchedule: [],
      });
      return activityId;
    });

    const keys = await servedKeys(t, scholar, {
      problemSetActivityId: activityId,
      skillKeys: targetSkillKeys,
    });
    expect(keys).toContain(RESTED);
  });
});

describe("practiceSession — the mapping band is exempt from the rest", () => {
  test("a persistent skill missed 10 minutes ago is still probed as mapping", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.practiceSkills.seedGraph, {});
    const scholar = await seedScholar(t);
    const asScholar = await asUser(t, scholar);
    const serve = () =>
      asScholar.query(api.practiceSkills.practiceSession, {
        scholarId: scholar,
        seed: 7,
        domain: DOMAIN,
        includeMapping: true,
      });

    // Unmapped: the run leads with placement probes. Take the first one.
    const before = await serve();
    const probe = before.items.find(
      (item: { lane?: string }) => item.lane === "mapping",
    );
    expect(probe).toBeDefined();
    const probedKey = probe!.skillKey;

    // Make that skill persistent and miss it in this sitting.
    const now = Date.now();
    await t.run(async (ctx) => {
      for (const ago of [72 * HOUR, 48 * HOUR, 24 * HOUR, 10 * MINUTE]) {
        await ctx.db.insert("practiceAttempts", {
          scholarId: scholar,
          nodeKey: probedKey,
          domain: DOMAIN,
          correct: false,
          lane: "review",
          breakerEligible: true,
          createdAt: now - ago,
        });
      }
    });

    const after = await serve();
    expect(
      after.items.some(
        (item: { skillKey: string; lane?: string }) =>
          item.skillKey === probedKey && item.lane === "mapping",
      ),
    ).toBe(true);
  });
});

describe("practiceSession — the empty-run fallback waits for mapping work", () => {
  test("an ordinary queue emptied by the rest serves mapping probes, not the rested review", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    await seedSkills(t, [RESTED]);
    await seedPersistentMisses(t, scholar, 10 * MINUTE);
    // Whole-number is mapped, so its ordinary work is not suppressed; the
    // fraction domain is unmapped and has one probeable node.
    const probeKey = "unit_fraction";
    expect(hasTemplate(probeKey)).toBe(true);
    await t.run(async (ctx) => {
      // A grade-3 scholar: fractions are in the grade ring, so they are owed mapping.
      await ctx.db.patch(scholar, { gradeLevel: "3" });
      await ctx.db.insert("practicePlacements", {
        scholarId: scholar,
        domain: DOMAIN,
        status: "complete",
        probesAnswered: 6,
        updatedAt: Date.now(),
      });
      await ctx.db.insert("knowledgeNodes", {
        nodeKey: probeKey,
        label: "Unit fractions",
        domain: "fraction-arithmetic",
        strand: "fractions",
        grade: "3",
        source: "practice",
      });
    });

    const asScholar = await asUser(t, scholar);
    const session = await asScholar.query(api.practiceSkills.practiceSession, {
      scholarId: scholar,
      seed: 7,
      domain: DOMAIN,
      size: 4,
      includeMapping: true,
    });
    const items = session.items as { skillKey: string; lane?: string }[];
    expect(items.some((item) => item.lane === "mapping")).toBe(true);
    expect(items.map((item) => item.skillKey)).not.toContain(RESTED);
  });

  test("with no mapping probe to serve, the rested review comes back", async () => {
    const t = convexTest(schema, modules);
    const scholar = await seedScholar(t);
    await seedSkills(t, [RESTED]);
    await seedPersistentMisses(t, scholar, 10 * MINUTE);

    const keys = await servedKeys(t, scholar, { includeMapping: true });
    expect(keys).toContain(RESTED);
  });
});
