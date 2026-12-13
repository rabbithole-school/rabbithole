import { convexTest } from "convex-test";
import { insertAssignmentWithSchedule } from "./scheduleFixtures";
import { afterEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { STRUGGLING_MISS_THRESHOLD } from "../lib/practice/scheduler";
import {
  overnightLaneTitle,
  sinceDayTitle,
  strugglingSkillCount,
} from "../teacherToday";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const NOW = Date.parse("2026-07-13T20:00:00.000Z"); // Monday, 10:00 HST
const DAY_MS = 24 * 60 * 60 * 1000;

async function withUser(
  t: ReturnType<typeof convexTest>,
  userId: Id<"users">,
) {
  const sessionId = await t.run(async (ctx) => {
    const session: Omit<Doc<"authSessions">, "_id" | "_creationTime"> = {
      userId,
      expirationTime: Date.now() + 60 * 60 * 1000,
    };
    return ctx.db.insert("authSessions", session);
  });
  return t.withIdentity({
    subject: `${userId}|${sessionId}`,
    issuer: "https://convex.dev",
  });
}

async function seedWorld(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    const homeInstitutionId = await ctx.db.insert("institutions", {
      name: "Home School",
      slug: "home-school",
      kind: "school",
      isPrimary: true,
    });
    const otherInstitutionId = await ctx.db.insert("institutions", {
      name: "Other School",
      slug: "other-school",
      kind: "school",
    });
    const teacherId = await ctx.db.insert("users", {
      name: "Test Teacher",
      username: "today-teacher",
      role: "teacher",
    });
    const homeScholarId = await ctx.db.insert("users", {
      name: "Home Scholar",
      username: "home-scholar",
      role: "scholar",
      institutionId: homeInstitutionId,
    });
    const otherScholarId = await ctx.db.insert("users", {
      name: "Other Scholar",
      username: "other-scholar",
      role: "scholar",
      institutionId: otherInstitutionId,
    });
    const unaffiliatedHomeScholarId = await ctx.db.insert("users", {
      name: "Unaffiliated Home Scholar",
      username: "unaffiliated-home-scholar",
      role: "scholar",
      institutionId: homeInstitutionId,
    });
    await ctx.db.insert("memberships", {
      userId: teacherId,
      role: "teacher",
      institutionId: homeInstitutionId,
    });
    await ctx.db.insert("memberships", {
      userId: homeScholarId,
      role: "scholar",
      institutionId: homeInstitutionId,
    });
    await ctx.db.insert("memberships", {
      userId: otherScholarId,
      role: "scholar",
      institutionId: otherInstitutionId,
    });
    await ctx.db.insert("memberships", {
      userId: unaffiliatedHomeScholarId,
      role: "scholar",
      institutionId: homeInstitutionId,
    });
    await ctx.db.insert("teacherAffinities", {
      teacherId,
      scholarIds: [homeScholarId],
      groupIds: [],
    });

    const unitId = await ctx.db.insert("units", {
      teacherId,
      title: "Today Unit",
      isActive: true,
    });
    const lessonId = await ctx.db.insert("lessons", {
      unitId,
      title: "Today Lesson",
      order: 0,
    });
    const activityId = await ctx.db.insert("activities", {
      lessonId,
      title: "Today Activity",
      kind: "online",
      systemPrompt: "Explore.",
      order: 0,
    });
    const assignmentId = await insertAssignmentWithSchedule(ctx, {
      teacherId,
      unitId,
      title: "Today Assignment",
      scholarIds: [homeScholarId],
      startedAt: NOW - DAY_MS,
      activitySchedule: [
        {
          activityId,
          mode: "classFocus",
          setAt: NOW - 60 * 60 * 1000,
        },
      ],
    });
    const sessionId = await ctx.db.insert("sessions", {
      userId: homeScholarId,
      unitId,
      lessonId,
      activityId,
      assignmentId,
      title: "Today session",
      isArchived: false,
      lastMessageAt: NOW - 30 * 60 * 1000,
    });
    await ctx.db.insert("analyses", {
      sessionId,
      onTaskScore: 0.4,
      concernFlags: ["Needs a fresh entry point"],
      summary: "The latest session has lost momentum.",
    });
    await ctx.db.insert("seeds", {
      scholarId: homeScholarId,
      origin: "ai",
      status: "pending",
      topic: "Tidal clocks",
      suggestionType: "extension",
      rationale: "A useful next connection.",
    });
    await ctx.db.insert("seeds", {
      scholarId: otherScholarId,
      origin: "ai",
      status: "pending",
      topic: "Outside scope",
      suggestionType: "extension",
      rationale: "Must stay outside this teacher's inbox.",
    });
    await ctx.db.insert("seeds", {
      scholarId: unaffiliatedHomeScholarId,
      origin: "ai",
      status: "pending",
      topic: "Still in institution scope",
      suggestionType: "extension",
      rationale: "Affinity should prioritize, not hide this row.",
    });
    await ctx.db.insert("deliverables", {
      activityId,
      scholarId: homeScholarId,
      sessionId,
      assignmentId,
      submittedAt: NOW - 20 * 60 * 1000,
      textContent: "Submitted work",
    });
    await ctx.db.insert("classDigests", {
      scope: "activity",
      assignmentId,
      activityId,
      status: "ready",
      generatedAt: NOW - 10 * 60 * 1000,
      headline: "The class found two distinct approaches.",
    });

    const periodId = await ctx.db.insert("reportingPeriods", {
      label: "Current term",
      startsAt: NOW - 30 * DAY_MS,
      endsAt: NOW + 30 * DAY_MS,
      status: "open",
      institutionId: homeInstitutionId,
    });
    const groupId = await ctx.db.insert("scholarGroups", {
      teacherId,
      name: "Home Pod",
      scholarIds: [homeScholarId],
    });
    const blockId = await ctx.db.insert("scheduleBlocks", {
      periodId,
      key: "morning",
      label: "Morning block",
      startLocal: "09:00",
      endLocal: "10:30",
      weekdays: [1],
      order: 0,
      kind: "class",
    });
    await ctx.db.insert("schedulePlacements", {
      periodId,
      groupId,
      weekday: 1,
      blockId,
      subject: "Inquiry",
      teacherId,
      assignmentId,
      activityId,
      mode: "classFocus",
    });

    await ctx.db.insert("practiceAttempts", {
      scholarId: homeScholarId,
      nodeKey: "adding",
      correct: true,
      domain: "whole-number-arithmetic",
      lane: "frontier",
      createdAt: NOW - 5 * 60 * 1000,
    });
    await ctx.db.insert("practiceMastery", {
      scholarId: homeScholarId,
      skillKey: "adding",
      domain: "whole-number-arithmetic",
      repetition: 4,
      halfLifeDays: 2,
      frontier: true,
      source: "practice",
      updatedAt: NOW,
      frontierAdvancedAt: NOW - 4 * 60 * 1000,
    });

    return {
      teacherId,
      homeInstitutionId,
      homeScholarId,
      otherScholarId,
      unaffiliatedHomeScholarId,
      assignmentId,
      activityId,
      lessonId,
      unitId,
    };
  });
}

/** A practice skill the scholar keeps missing (missStreak at the threshold). */
async function seedStruggle(
  t: ReturnType<typeof convexTest>,
  scholarId: Id<"users">,
  skillKey: string,
) {
  await t.run(async (ctx) => {
    await ctx.db.insert("practiceMastery", {
      scholarId,
      skillKey,
      domain: "whole-number-arithmetic",
      repetition: 2,
      halfLifeDays: 2,
      frontier: false,
      source: "practice",
      missStreak: STRUGGLING_MISS_THRESHOLD,
      updatedAt: NOW,
    });
  });
}

/**
 * A Quest the scholar wrote and started, untouched for six days: an active
 * Quest past QUEST_STALLED_MS (five days). Returns its session, the one the
 * Needs-a-look row should link to.
 */
async function seedStalledQuest(
  t: ReturnType<typeof convexTest>,
  scholarId: Id<"users">,
  teacherId: Id<"users">,
) {
  return t.run(async (ctx) => {
    const unitId = await ctx.db.insert("units", {
      teacherId,
      title: "Tide pool Quest",
      isActive: true,
      authorScholarId: scholarId,
    });
    const lessonId = await ctx.db.insert("lessons", {
      unitId,
      title: "Tide pool lesson",
      order: 0,
    });
    const activityId = await ctx.db.insert("activities", {
      lessonId,
      title: "Tide pool activity",
      kind: "online",
      systemPrompt: "Explore.",
      order: 0,
    });
    return ctx.db.insert("sessions", {
      userId: scholarId,
      unitId,
      lessonId,
      activityId,
      title: "Tide pool session",
      isArchived: false,
      lastMessageAt: NOW - 6 * DAY_MS,
    });
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("teacherToday struggling-skill read", () => {
  test("uses the bounded miss-streak index instead of collecting a scholar's mastery rows", async () => {
    const collect = vi.fn().mockResolvedValue([
      { missStreak: STRUGGLING_MISS_THRESHOLD },
      { missStreak: STRUGGLING_MISS_THRESHOLD + 1 },
    ]);
    const gte = vi.fn();
    const eq = vi.fn(() => ({ gte }));
    const withIndex = vi.fn(
      (
        _index: string,
        range: (query: { eq: typeof eq }) => { gte: typeof gte },
      ) => {
        range({ eq });
        return { collect };
      },
    );
    const query = vi.fn(() => ({ withIndex }));
    const ctx = { db: { query } } as unknown as QueryCtx;
    const scholarId = "scholar-id" as Id<"users">;

    await expect(strugglingSkillCount(ctx, scholarId)).resolves.toBe(2);
    expect(query).toHaveBeenCalledWith("practiceMastery");
    expect(withIndex).toHaveBeenCalledWith(
      "by_scholar_miss_streak",
      expect.any(Function),
    );
    expect(eq).toHaveBeenCalledWith("scholarId", scholarId);
    expect(gte).toHaveBeenCalledWith(
      "missStreak",
      STRUGGLING_MISS_THRESHOLD,
    );
    expect(collect).toHaveBeenCalledOnce();
  });
});

describe("teacherToday.todayForTeacher", () => {
  test("returns the four composed lanes on seeded data", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    const asTeacher = await withUser(t, world.teacherId);

    const result = await asTeacher.query(
      api.teacherToday.todayForTeacher,
      { institutionScope: "home-school" },
    );

    expect(new Set(Object.keys(result))).toEqual(
      new Set([
        "needsALook",
        "waitingOnYou",
        "todaysPlan",
        "overnight",
        "overnightTitle",
        "closure",
        "birthdays",
        "prepGroups",
      ]),
    );
    // A normal seeded day is not a school closure.
    expect(result.closure).toBeNull();
    // The home scholar's analysis carries a concern flag, but nothing has
    // stalled and no skill is struggling, so the lane is empty: a concern flag
    // alone no longer puts a scholar in Needs a look (Dec 2026).
    expect(result.needsALook).toEqual([]);
    expect(new Set(result.waitingOnYou.map((row) => row.kind))).toEqual(
      new Set(["seeds", "deliverables", "digest"]),
    );
    expect(result.todaysPlan[0]).toEqual(
      expect.objectContaining({
        assignmentId: world.assignmentId,
        activityId: world.activityId,
        startedCount: 1,
        totalCount: 1,
        verb: "Open",
      }),
    );
    expect(new Set(result.overnight.map((row) => row.kind))).toEqual(
      new Set(["practice", "frontier"]),
    );
    // NOW is Monday 10:00 HST — mid-day, so the rail is "So far today", not a
    // hardcoded "Overnight", and each row's phrase is derived from its real age
    // (the seeded events are minutes old → "just now"), never asserted. This is
    // the F1 regression guard: no row may claim "since yesterday" / "overnight".
    expect(result.overnightTitle).toBe("So far today");
    const practiceRow = result.overnight.find((row) => row.kind === "practice");
    expect(practiceRow?.label).toContain("just now");
    for (const row of result.overnight) {
      expect(row.label).not.toContain("since yesterday");
      expect(row.label).not.toContain("overnight");
    }
  });

  test("the practice row reads only attempts inside the overnight window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await t.run(async (ctx) => {
      const seeded = await ctx.db
        .query("practiceAttempts")
        .withIndex("by_scholar", (q) => q.eq("scholarId", world.homeScholarId))
        .collect();
      for (const row of seeded) await ctx.db.delete(row._id);
      // Weeks of history before the window: none of it is "since this morning".
      for (let index = 0; index < 50; index += 1) {
        await ctx.db.insert("practiceAttempts", {
          scholarId: world.homeScholarId,
          nodeKey: "adding",
          correct: true,
          domain: "whole-number-arithmetic",
          lane: "frontier",
          createdAt: NOW - (3 + index) * 24 * 60 * 60 * 1000,
        });
      }
    });
    const asTeacher = await withUser(t, world.teacherId);
    const query = () =>
      asTeacher.query(api.teacherToday.todayForTeacher, {
        institutionScope: "home-school",
      });

    const before = await query();
    expect(before.overnight.some((row) => row.kind === "practice")).toBe(false);

    await t.run(async (ctx) => {
      await ctx.db.insert("practiceAttempts", {
        scholarId: world.homeScholarId,
        nodeKey: "adding",
        correct: true,
        domain: "whole-number-arithmetic",
        lane: "frontier",
        createdAt: NOW - 2 * 60 * 1000,
      });
    });
    const after = await query();
    const practiceRow = after.overnight.find((row) => row.kind === "practice");
    expect(practiceRow?.label).toBe("1 scholar completed practice just now.");
  });

  test("surfaces a struggling scholar in Needs a look", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    const asTeacher = await withUser(t, world.teacherId);

    // Baseline: the unaffiliated home scholar is in the institution lens but
    // has nothing flagging them, so they are not in Needs a look.
    const before = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    expect(
      before.needsALook.some(
        (row) => row.scholarId === world.unaffiliatedHomeScholarId,
      ),
    ).toBe(false);

    // A non-struggling mastery row does not turn an otherwise quiet scholar
    // into a Needs a look row.
    await t.run(async (ctx) => {
      await ctx.db.insert("practiceMastery", {
        scholarId: world.unaffiliatedHomeScholarId,
        skillKey: "subtraction",
        domain: "whole-number-arithmetic",
        repetition: 2,
        halfLifeDays: 2,
        frontier: false,
        source: "practice",
        missStreak: STRUGGLING_MISS_THRESHOLD - 1,
        updatedAt: NOW,
      });
    });
    const afterNonStruggling = await asTeacher.query(
      api.teacherToday.todayForTeacher,
      { institutionScope: "home-school" },
    );
    expect(
      afterNonStruggling.needsALook.some(
        (row) => row.scholarId === world.unaffiliatedHomeScholarId,
      ),
    ).toBe(false);

    // Two recent misses on a skill (missStreak >= threshold) → struggling.
    await t.run(async (ctx) => {
      await ctx.db.insert("practiceMastery", {
        scholarId: world.unaffiliatedHomeScholarId,
        skillKey: "regrouping",
        domain: "whole-number-arithmetic",
        repetition: 2,
        halfLifeDays: 2,
        frontier: false,
        source: "practice",
        missStreak: STRUGGLING_MISS_THRESHOLD,
        updatedAt: NOW,
      });
    });
    const after = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    const row = after.needsALook.find(
      (r) => r.scholarId === world.unaffiliatedHomeScholarId,
    );
    expect(row).toBeDefined();
    expect(row?.reason).toBe("Needs review on 1 skill.");

    // A second struggling skill pluralizes the count.
    await t.run(async (ctx) => {
      await ctx.db.insert("practiceMastery", {
        scholarId: world.unaffiliatedHomeScholarId,
        skillKey: "place-value",
        domain: "whole-number-arithmetic",
        repetition: 2,
        halfLifeDays: 2,
        frontier: false,
        source: "practice",
        missStreak: STRUGGLING_MISS_THRESHOLD + 1,
        updatedAt: NOW,
      });
    });
    const afterTwo = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    expect(
      afterTwo.needsALook.find(
        (r) => r.scholarId === world.unaffiliatedHomeScholarId,
      )?.reason,
    ).toBe("Needs review on 2 skills.");
  });

  test("suppresses a stale narrative summary but keeps the live clauses", async () => {
    vi.useFakeTimers();
    // Seed the whole world 10 days in the past so the observer analysis (and
    // its present-tense summary) ages, then query at two later instants.
    vi.setSystemTime(NOW - 10 * DAY_MS);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("practiceMastery", {
        scholarId: world.homeScholarId,
        skillKey: "regrouping",
        domain: "whole-number-arithmetic",
        repetition: 2,
        halfLifeDays: 2,
        frontier: false,
        source: "practice",
        missStreak: STRUGGLING_MISS_THRESHOLD,
        updatedAt: NOW,
      });
    });
    const asTeacher = await withUser(t, world.teacherId);

    // Two days after the analysis: young enough to narrate as current.
    vi.setSystemTime(NOW - 8 * DAY_MS);
    const whileFresh = await asTeacher.query(
      api.teacherToday.todayForTeacher,
      { institutionScope: "home-school" },
    );
    expect(
      whileFresh.needsALook.find(
        (row) => row.scholarId === world.homeScholarId,
      )?.reason,
    ).toContain("The latest session has lost momentum.");

    // Ten days after: the same summary would render as a false present-tense
    // claim, so the row drops it and keeps only the struggle clause (a
    // genuinely live signal). A fresh analysis whose summary is EMPTY must not
    // launder the old summary as current (the narrative ages by its own
    // timestamp, not by the newest analysis).
    vi.setSystemTime(NOW);
    await t.run(async (ctx) => {
      const session = await ctx.db
        .query("sessions")
        .withIndex("by_user", (q) => q.eq("userId", world.homeScholarId))
        .first();
      if (!session) throw new Error("expected seeded session");
      await ctx.db.insert("analyses", {
        sessionId: session._id,
        onTaskScore: 0.4,
        concernFlags: [],
        summary: "   ",
      });
    });
    const whileStale = await asTeacher.query(
      api.teacherToday.todayForTeacher,
      { institutionScope: "home-school" },
    );
    const staleRow = whileStale.needsALook.find(
      (row) => row.scholarId === world.homeScholarId,
    );
    expect(staleRow?.reason).toBe("Needs review on 1 skill.");
  });

  test("archived and offline sessions' analyses do not narrate the reason", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await seedStruggle(t, world.homeScholarId, "regrouping");
    const asTeacher = await withUser(t, world.teacherId);

    // Archive the session behind the seeded analysis; its summary should stop
    // narrating the row.
    await t.run(async (ctx) => {
      const session = await ctx.db
        .query("sessions")
        .withIndex("by_user", (q) => q.eq("userId", world.homeScholarId))
        .first();
      if (!session) throw new Error("expected seeded session");
      await ctx.db.patch(session._id, { isArchived: true });
    });

    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    const row = result.needsALook.find(
      (r) => r.scholarId === world.homeScholarId,
    );
    expect(row?.reason).toBe("Needs review on 1 skill.");

    // An offline session's analysis is excluded the same way.
    await t.run(async (ctx) => {
      const sessionId = await ctx.db.insert("sessions", {
        userId: world.homeScholarId,
        title: "Offline capture",
        isArchived: false,
        isOffline: true,
        lastMessageAt: NOW - 5 * 60 * 1000,
      });
      await ctx.db.insert("analyses", {
        sessionId,
        onTaskScore: 0.3,
        concernFlags: ["Offline concern"],
        summary: "Offline session summary.",
      });
    });
    const afterOffline = await asTeacher.query(
      api.teacherToday.todayForTeacher,
      { institutionScope: "home-school" },
    );
    const offlineRow = afterOffline.needsALook.find(
      (r) => r.scholarId === world.homeScholarId,
    );
    expect(offlineRow?.reason).toBe("Needs review on 1 skill.");
  });

  test("a struggle brings a scholar in, led by the observer's fresh summary", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    const asTeacher = await withUser(t, world.teacherId);

    // The observer's concern flag and summary alone don't bring the home
    // scholar in.
    const before = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    expect(
      before.needsALook.some((row) => row.scholarId === world.homeScholarId),
    ).toBe(false);

    await t.run(async (ctx) => {
      await ctx.db.insert("practiceMastery", {
        scholarId: world.homeScholarId,
        skillKey: "regrouping",
        domain: "whole-number-arithmetic",
        repetition: 2,
        halfLifeDays: 2,
        frontier: false,
        source: "practice",
        missStreak: STRUGGLING_MISS_THRESHOLD,
        updatedAt: NOW,
      });
    });

    const after = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    expect(
      after.needsALook.find((row) => row.scholarId === world.homeScholarId)
        ?.reason,
    ).toBe("The latest session has lost momentum. Needs review on 1 skill.");
  });

  test("orders the lane by struggling skills, never by the observer", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    // The home scholar carries the observer's concern flag and one struggle;
    // the unaffiliated scholar has no analysis at all but two struggles, so
    // they lead despite sorting later by name.
    await seedStruggle(t, world.homeScholarId, "regrouping");
    await seedStruggle(t, world.unaffiliatedHomeScholarId, "regrouping");
    await seedStruggle(t, world.unaffiliatedHomeScholarId, "place-value");
    const asTeacher = await withUser(t, world.teacherId);

    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    expect(result.needsALook.map((row) => row.scholarId)).toEqual([
      world.unaffiliatedHomeScholarId,
      world.homeScholarId,
    ]);
  });

  test("a stalled Quest alone brings a scholar in, linked to its session", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    // No analysis and no struggling skill: only the Quest has gone quiet.
    const questSessionId = await seedStalledQuest(
      t,
      world.unaffiliatedHomeScholarId,
      world.teacherId,
    );
    const asTeacher = await withUser(t, world.teacherId);

    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    expect(result.needsALook).toEqual([
      {
        scholarId: world.unaffiliatedHomeScholarId,
        name: "Unaffiliated Home Scholar",
        reason: "An active session has gone quiet.",
        sessionId: questSessionId,
      },
    ]);
  });

  test("at equal struggle counts a stalled Quest goes first", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    // One struggle each; only the unaffiliated scholar's Quest has stalled, so
    // they lead even though their name sorts later.
    await seedStruggle(t, world.homeScholarId, "regrouping");
    await seedStruggle(t, world.unaffiliatedHomeScholarId, "regrouping");
    await seedStalledQuest(t, world.unaffiliatedHomeScholarId, world.teacherId);
    const asTeacher = await withUser(t, world.teacherId);

    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    expect(result.needsALook.map((row) => row.scholarId)).toEqual([
      world.unaffiliatedHomeScholarId,
      world.homeScholarId,
    ]);
    expect(result.needsALook[0].reason).toBe(
      "An active session has gone quiet. Needs review on 1 skill.",
    );
  });

  test("suppresses a ready digest whose analysis watermark trails current source", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await t.run(async (ctx) => {
      const session = await ctx.db.query("sessions").first();
      // A later observer analysis resolves the earlier concern on the same
      // session — the current scholar state is "resolved", not "cut off".
      await ctx.db.insert("analyses", {
        sessionId: session!._id,
        summary: "Leilani used a drawing to resolve the paradox.",
      });
      await ctx.db.insert("practiceMastery", {
        scholarId: world.homeScholarId,
        skillKey: "regrouping",
        domain: "whole-number-arithmetic",
        repetition: 2,
        halfLifeDays: 2,
        frontier: false,
        source: "practice",
        missStreak: STRUGGLING_MISS_THRESHOLD,
        updatedAt: NOW,
      });
      // A ready cohort digest generated BEFORE that analysis: its watermark
      // (far in the past) now trails current source, so its "cut off"
      // headline is contradicted and must be suppressed.
      await ctx.db.insert("classDigests", {
        scope: "cohort",
        assignmentId: world.assignmentId,
        status: "ready",
        generatedAt: NOW - 10 * 60 * 1000,
        headline: "Leilani mid-challenge — session cut off before resolution.",
        sourceSnapshot: {
          completedCount: 0,
          startedCount: 1,
          deliverableCount: 0,
          latestAnalysisAt: 1,
          latestMessageAt: 1,
        },
      });
    });

    const asTeacher = await withUser(t, world.teacherId);
    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });

    // needsALook reflects the newest (resolved) observer read…
    expect(result.needsALook[0]?.reason).toBe(
      "Leilani used a drawing to resolve the paradox. Needs review on 1 skill.",
    );
    // …and Today does NOT surface the contradicted "cut off" digest headline.
    expect(
      result.waitingOnYou.some((row) =>
        row.label.includes("session cut off before resolution"),
      ),
    ).toBe(false);
  });

  test("requires a teacher and stays inside the teacher's institution", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    const asTeacher = await withUser(t, world.teacherId);
    const asScholar = await withUser(t, world.homeScholarId);

    await expect(
      asScholar.query(api.teacherToday.todayForTeacher, {
        institutionScope: "home-school",
      }),
    ).rejects.toThrow();

    await seedStruggle(t, world.homeScholarId, "regrouping");
    await t.run(async (ctx) => {
      await ctx.db.insert("practiceMastery", {
        scholarId: world.otherScholarId,
        skillKey: "outside-scope",
        domain: "whole-number-arithmetic",
        repetition: 2,
        halfLifeDays: 2,
        frontier: false,
        source: "practice",
        missStreak: STRUGGLING_MISS_THRESHOLD,
        updatedAt: NOW,
      });
    });

    const result = await asTeacher.query(
      api.teacherToday.todayForTeacher,
      { institutionScope: "other-school" },
    );
    expect(result.needsALook).toHaveLength(1);
    expect(result.needsALook[0].scholarId).toBe(world.homeScholarId);
    expect(
      result.waitingOnYou.some((row) => row.label.includes("Other Scholar")),
    ).toBe(false);
    expect(
      result.waitingOnYou.some((row) =>
        row.label.includes("Unaffiliated Home Scholar"),
      ),
    ).toBe(true);
    expect(
      result.waitingOnYou.some((row) => row.label.includes("Outside scope")),
    ).toBe(false);
    expect(
      result.needsALook.some((row) => row.scholarId === world.otherScholarId),
    ).toBe(false);
  });

  test("morning after the weekend anchors to Friday and recovers the work", async () => {
    // Monday 06:00 HST — before first bell, so the rail looks BACK across the
    // weekend to the last day the class met (Friday). Work that a fixed 20h
    // window would silently drop must resurface, under an honest title.
    const MON_6AM_HST = Date.parse("2026-07-13T16:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(MON_6AM_HST);
    const t = convexTest(schema, modules);
    const teacherId = await t.run(async (ctx) => {
      const institutionId = await ctx.db.insert("institutions", {
        name: "Anchor School",
        slug: "anchor-school",
        kind: "school",
        isPrimary: true,
      });
      const teacher = await ctx.db.insert("users", {
        name: "Anchor Teacher",
        username: "anchor-teacher",
        role: "teacher",
      });
      const scholar = await ctx.db.insert("users", {
        name: "Anchor Scholar",
        username: "anchor-scholar",
        role: "scholar",
        institutionId,
      });
      await ctx.db.insert("memberships", {
        userId: teacher,
        role: "teacher",
        institutionId,
      });
      await ctx.db.insert("memberships", {
        userId: scholar,
        role: "scholar",
        institutionId,
      });
      // Practice on Saturday ~10:00 HST — 44h before "now", i.e. OUTSIDE a
      // fixed 20h window, but squarely "over the weekend."
      await ctx.db.insert("practiceAttempts", {
        scholarId: scholar,
        nodeKey: "adding",
        correct: true,
        domain: "whole-number-arithmetic",
        lane: "frontier",
        createdAt: Date.parse("2026-07-11T20:00:00.000Z"),
      });
      return teacher;
    });

    const asTeacher = await withUser(t, teacherId);
    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "anchor-school",
    });

    expect(result.overnightTitle).toBe("Over the weekend");
    const practiceRow = result.overnight.find((row) => row.kind === "practice");
    expect(practiceRow).toBeTruthy();
    expect(practiceRow?.label).toContain("over the weekend");
  });
});

describe("birthday surfacing", () => {
  test("todayForTeacher.birthdays includes a scoped scholar whose birthday is today", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW); // 2026-07-13 10:00 HST → institution day 2026-07-13
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(world.homeScholarId, { dateOfBirth: "2015-07-13" });
      // Out-of-scope (Other School) scholar also has a birthday today — must
      // NOT leak into this teacher's home-school scope.
      await ctx.db.patch(world.otherScholarId, { dateOfBirth: "2016-07-13" });
    });
    const asTeacher = await withUser(t, world.teacherId);

    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });

    expect(result.birthdays).toEqual([
      expect.objectContaining({
        scholarId: world.homeScholarId,
        name: "Home Scholar",
        nth: 11,
        nthLabel: "11th Birthday",
      }),
    ]);
  });

  test("todayForTeacher.birthdays is empty when nobody has a birthday today", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(world.homeScholarId, { dateOfBirth: "2015-01-02" });
    });
    const asTeacher = await withUser(t, world.teacherId);

    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });

    expect(result.birthdays).toEqual([]);
  });

  test("birthdaysForWeek keys a birthday to the matching weekday column", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await t.run(async (ctx) => {
      // Monday-of-week is 2026-07-13; give the scholar a Wednesday (07-15) DOB.
      await ctx.db.patch(world.homeScholarId, { dateOfBirth: "2017-07-15" });
    });
    const asTeacher = await withUser(t, world.teacherId);

    const rows = await asTeacher.query(api.birthdays.birthdaysForWeek, {
      mondayKey: "2026-07-13",
      institutionScope: "home-school",
    });

    expect(rows).toEqual([
      expect.objectContaining({
        weekday: 3, // Wednesday
        scholarId: world.homeScholarId,
        nth: 9,
        nthLabel: "9th Birthday",
      }),
    ]);
  });

  test("birthdaysForRoster returns only enrolled scholars in the institution lens", async () => {
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(world.homeScholarId, { dateOfBirth: "2015-07-13" });
      await ctx.db.patch(world.unaffiliatedHomeScholarId, {
        dateOfBirth: "2016-03-05",
      });
      await ctx.db.patch(world.otherScholarId, { dateOfBirth: "2017-01-02" });
      const guestId = await ctx.db.insert("users", {
        name: "Visiting Scholar",
        username: "visiting-scholar",
        role: "scholar",
        institutionId: world.homeInstitutionId,
        enrollmentStanding: "program_guest",
        dateOfBirth: "2018-02-03",
      });
      await ctx.db.insert("memberships", {
        userId: guestId,
        role: "scholar",
        institutionId: world.homeInstitutionId,
      });
    });
    const asTeacher = await withUser(t, world.teacherId);

    const rows = await asTeacher.query(
      api.birthdays.birthdaysForRoster,
      { institutionScope: "home-school" },
    );

    expect(rows).toEqual([
      {
        scholarId: world.unaffiliatedHomeScholarId,
        name: "Unaffiliated Home Scholar",
        username: "unaffiliated-home-scholar",
        month: 3,
        day: 5,
      },
      {
        scholarId: world.homeScholarId,
        name: "Home Scholar",
        username: "home-scholar",
        month: 7,
        day: 13,
      },
    ]);
  });
});

describe("digest suppression on completion", () => {
  test("a completion since generation suppresses the contradicted digest row", async () => {
    // The Today suppression is watermark-only by design (counts alone never
    // suppressed), so before the completion leg existed a digest written
    // before a scholar finished kept its row — beside a Run page that already
    // said the work was done.
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("classDigests", {
        scope: "cohort",
        assignmentId: world.assignmentId,
        status: "ready",
        // Newest read on this assignment, so it is the one row dedupe keeps.
        generatedAt: NOW - 60 * 1000,
        headline: "Nobody has finished this yet.",
        sourceSnapshot: {
          completedCount: 0,
          startedCount: 1,
          deliverableCount: 0,
          // Analysis + message legs deliberately ahead of current source, so
          // the ONLY thing that can trail is completion.
          latestAnalysisAt: NOW + DAY_MS,
          latestMessageAt: NOW + DAY_MS,
          latestCompletionAt: NOW - 20 * 60 * 1000,
        },
      });
    });
    const asTeacher = await withUser(t, world.teacherId);

    const before = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    expect(
      before.waitingOnYou.some((row) =>
        row.label.includes("Nobody has finished this yet"),
      ),
    ).toBe(true);

    await t.run(async (ctx) => {
      await ctx.db.insert("activityCompletions", {
        scholarId: world.homeScholarId,
        activityId: world.activityId,
        lessonId: world.lessonId,
        unitId: world.unitId,
        assignmentId: world.assignmentId,
        completedAt: NOW - 60 * 1000,
      });
    });

    const after = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    expect(
      after.waitingOnYou.some((row) =>
        row.label.includes("Nobody has finished this yet"),
      ),
    ).toBe(false);
  });

  // Rows generated BEFORE the completion leg shipped carry the two original
  // watermark legs and no `latestCompletionAt`. `watermarkAdvanced` skips an
  // absent leg by design, and this surface is watermark-only — so without a
  // fallback a completion landing after deploy would leave a pre-deploy digest
  // standing in Today, which is the very hole this work closes.
  async function seedLegacyDigest(
    t: ReturnType<typeof convexTest>,
    world: Awaited<ReturnType<typeof seedWorld>>,
    completedCount: number,
  ) {
    await t.run(async (ctx) => {
      await ctx.db.insert("classDigests", {
        scope: "cohort",
        assignmentId: world.assignmentId,
        status: "ready",
        generatedAt: NOW - 60 * 1000,
        headline: "A digest written before completion watermarks existed.",
        sourceSnapshot: {
          completedCount,
          startedCount: 1,
          deliverableCount: 0,
          // Both original legs pinned AHEAD of current source, so the only
          // thing that can trail is completion.
          latestAnalysisAt: NOW + DAY_MS,
          latestMessageAt: NOW + DAY_MS,
          // latestCompletionAt deliberately absent — this is the legacy shape.
        },
      });
    });
  }

  async function legacyDigestShows(
    t: ReturnType<typeof convexTest>,
    world: Awaited<ReturnType<typeof seedWorld>>,
  ) {
    const asTeacher = await withUser(t, world.teacherId);
    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    return result.waitingOnYou.some((row) =>
      row.label.includes("written before completion watermarks existed"),
    );
  }

  async function completeOnce(
    t: ReturnType<typeof convexTest>,
    world: Awaited<ReturnType<typeof seedWorld>>,
    scholarId: Id<"users">,
  ) {
    await t.run(async (ctx) => {
      await ctx.db.insert("activityCompletions", {
        scholarId,
        activityId: world.activityId,
        lessonId: world.lessonId,
        unitId: world.unitId,
        assignmentId: world.assignmentId,
        completedAt: NOW - 60 * 1000,
      });
    });
  }

  test("a legacy digest with no completion leg still trails once a completion lands", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    // Snapshotted at 0 completions; one lands afterwards.
    await seedLegacyDigest(t, world, 0);
    expect(await legacyDigestShows(t, world)).toBe(true);

    await completeOnce(t, world, world.homeScholarId);

    expect(await legacyDigestShows(t, world)).toBe(false);
  });

  test("a legacy digest whose completion count is unchanged is left alone", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    // The completion already existed when the digest was written, so its
    // snapshot matches current source: nothing has happened since, and an
    // absent leg must NOT be read as "stale".
    await completeOnce(t, world, world.homeScholarId);
    await seedLegacyDigest(t, world, 1);

    expect(await legacyDigestShows(t, world)).toBe(true);
  });

  test("a digest with no snapshot at all keeps its pre-watermark behavior", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("classDigests", {
        scope: "cohort",
        assignmentId: world.assignmentId,
        status: "ready",
        generatedAt: NOW - 60 * 1000,
        headline: "No snapshot at all.",
        // sourceSnapshot absent — no counts to compare either.
      });
    });
    await completeOnce(t, world, world.homeScholarId);

    const asTeacher = await withUser(t, world.teacherId);
    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    expect(
      result.waitingOnYou.some((row) => row.label.includes("No snapshot at all")),
    ).toBe(true);
  });
});

describe("waiting-on-you digest rows", () => {
  test("one assignment yields one digest row, not one per digest scope", async () => {
    // The walkthrough saw two near-identical "class digest is ready" rows for
    // a single assignment: an assignment carries a cohort digest AND a digest
    // per activity, and every ready one used to emit its own row. Today is a
    // to-do list, so the unit of work is the assignment (T1 — one canonical
    // rendering per signal).
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await t.run(async (ctx) => {
      // seedWorld already inserted a ready ACTIVITY digest on this assignment.
      await ctx.db.insert("classDigests", {
        scope: "cohort",
        assignmentId: world.assignmentId,
        status: "ready",
        generatedAt: NOW - 5 * 60 * 1000,
        headline: "A second read of the same dispatch.",
      });
    });

    const asTeacher = await withUser(t, world.teacherId);
    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });

    const digestRows = result.waitingOnYou.filter(
      (row) => row.kind === "digest",
    );
    expect(digestRows).toHaveLength(1);
    // Newest-first: the freshest read is the one that survives.
    expect(digestRows[0].label).toContain("A second read of the same dispatch");
  });

  test("digests on different assignments each keep their row", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = convexTest(schema, modules);
    const world = await seedWorld(t);
    await t.run(async (ctx) => {
      const first = await ctx.db.get(world.assignmentId);
      const secondAssignmentId = await ctx.db.insert("assignments", {
        teacherId: world.teacherId,
        unitId: first!.unitId,
        title: "Second Assignment",
        scholarIds: [world.homeScholarId],
        startedAt: NOW - DAY_MS,
      });
      await ctx.db.insert("classDigests", {
        scope: "cohort",
        assignmentId: secondAssignmentId,
        status: "ready",
        generatedAt: NOW - 5 * 60 * 1000,
        headline: "A different dispatch entirely.",
      });
    });

    const asTeacher = await withUser(t, world.teacherId);
    const result = await asTeacher.query(api.teacherToday.todayForTeacher, {
      institutionScope: "home-school",
    });
    expect(
      result.waitingOnYou.filter((row) => row.kind === "digest"),
    ).toHaveLength(2);
  });
});

describe("overnight lane title", () => {
  // The walkthrough: a lane headed "SO FAR TODAY" whose only row read "1 of 1
  // finished last night's Show that 1/2 = 2/4". A heading is a claim (T7), so
  // it has to cover the oldest row the lane actually shows.
  test("names the previous school day when the lane carries a look-back row", () => {
    expect(overnightLaneTitle("So far today", false, "Since yesterday")).toBe(
      "Since yesterday",
    );
  });

  test("keeps the window title when there is no look-back row", () => {
    expect(overnightLaneTitle("So far today", false, null)).toBe("So far today");
  });

  test("keeps the window title when the window already reaches back", () => {
    // Before first bell the window itself spans the weekend, so its title is
    // already honest about the older rows — don't override it.
    expect(overnightLaneTitle("Over the weekend", true, "Since Friday")).toBe(
      "Over the weekend",
    );
  });
});

describe("sinceDayTitle", () => {
  test("the immediately preceding calendar day reads as yesterday", () => {
    expect(sinceDayTitle("2026-07-12", "2026-07-13")).toBe("Since yesterday");
  });

  test("a gap names the day the class was last in", () => {
    // Monday looking back across the weekend to Friday.
    expect(sinceDayTitle("2026-07-10", "2026-07-13")).toBe("Since Friday");
  });

  test("crosses a month boundary without claiming a gap", () => {
    expect(sinceDayTitle("2026-06-30", "2026-07-01")).toBe("Since yesterday");
  });
});
