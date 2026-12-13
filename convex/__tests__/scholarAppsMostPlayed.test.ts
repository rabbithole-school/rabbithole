// The teacher Apps page's "Most played" order (By scholars):
// scholarBuiltApps.playedForScholars names every unarchived app in the scope
// that was on screen in the window, by the same play-row rule as the row's
// own bar (lib/appTime.ts → countedPlayInterval), however far back the paged
// walk would have put it, without reading any app's code. The page orders
// them by each row's exact playing time (appListOrder.ts → sortByPlaying,
// tested there) and reads a shown row's card with scholarBuiltApps.appCard.
//
// Fixtures are the fictional dev cast.
import { convexTest } from "convex-test";
import { afterAll, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { sortByPlaying } from "../../components/teacherApps/appListOrder";
import {
  seedScholarInInstitution,
  seedStaffWithMembership,
  seedTestInstitution,
} from "./institutionTestHelpers";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

type T = ReturnType<typeof convexTest>;

// Sessions take their _creationTime from the clock.
vi.useFakeTimers({ toFake: ["Date"] });
afterAll(() => vi.useRealTimers());

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.UTC(2026, 10, 23, 22, 0);
const HTML = "<html><body>app</body></html>";

async function asUser(t: T, userId: Id<"users">) {
  const authSessionId = await t.run((ctx) =>
    ctx.db.insert("authSessions", {
      userId,
      expirationTime: Date.now() + 60 * 60 * 1000,
    }),
  );
  return t.withIdentity({
    subject: `${userId}|${authSessionId}`,
    issuer: "https://convex.dev",
  });
}

type App = { sessionId: Id<"sessions">; artifactId: Id<"artifacts"> };

async function seedWorld(t: T) {
  vi.setSystemTime(NOW - 40 * DAY);
  const institutionId = await seedTestInstitution(t);
  const otherInstitutionId = await seedTestInstitution(t, {
    slug: "other-school",
    name: "Other School",
  });
  const teacherId = await seedStaffWithMembership(t, {
    institutionId,
    name: "Avery Stone",
    username: "avery-stone",
  });
  const otherTeacherId = await seedStaffWithMembership(t, {
    institutionId: otherInstitutionId,
    username: "other-teacher",
  });
  const hoku = await seedScholarInInstitution(t, {
    institutionId,
    name: "Hoku Makani",
    username: "hoku",
  });
  const lehua = await seedScholarInInstitution(t, {
    institutionId,
    name: "Lehua Torres",
    username: "lehua",
  });

  const activityId = await t.run(async (ctx) => {
    const unitId = await ctx.db.insert("units", {
      teacherId,
      title: "Orbits",
      isActive: true,
      institutionId,
    });
    const lessonId = await ctx.db.insert("lessons", {
      unitId,
      title: "Leaving Earth",
      order: 0,
    });
    return await ctx.db.insert("activities", {
      lessonId,
      title: "Rocket Launch",
      kind: "vibecode",
      order: 0,
      buildContract: {
        gate: "Understand escape velocity",
        invariants: ["Gravity weakens with distance"],
        freedoms: ["The rocket's look"],
      },
    });
  });

  /** A free build (or, with `activity`, an app activity's session) holding
   *  a code artifact, started at `at`. */
  const app = async (
    userId: Id<"users">,
    title: string,
    at: number,
    extra: Record<string, unknown> = {},
  ): Promise<App> => {
    vi.setSystemTime(at);
    return await t.run(async (ctx) => {
      const sessionId = await ctx.db.insert("sessions", {
        userId,
        institutionId,
        title,
        sessionMode: "vibecode",
        isArchived: false,
        ...extra,
      });
      const artifactId = await ctx.db.insert("artifacts", {
        sessionId,
        title,
        content: HTML,
        lastEditedBy: "ai",
        revision: 2,
        type: "code",
        language: "html",
      });
      return { sessionId, artifactId };
    });
  };

  // Created oldest first: convex-test keeps creation times increasing, so
  // the clock only moves forward through this fixture.
  // Started long ago, so the paged walk would put it last; played this week.
  const oldFavorite = await app(hoku, "Star Painter", NOW - 30 * DAY);
  const onlyLastMonth = await app(hoku, "Tide Pools", NOW - 25 * DAY);
  // A free-play lineage: time on both members counts once, on the copy.
  const root = await app(lehua, "Rocket", NOW - 20 * DAY, { activityId });
  const copy = await app(lehua, "Rocket", NOW - 15 * DAY, {
    activityId,
    freePlay: true,
    freePlayOf: root.sessionId,
  });
  const untrackedOnly = await app(hoku, "Old Build", NOW - 12 * DAY);
  const untouchedOnly = await app(hoku, "Locked Screen", NOW - 11 * DAY);
  const archived = await app(lehua, "Put Away", NOW - 9 * DAY, {
    teacherArchivedAt: NOW - DAY,
  });
  // A teacher's starter the scholar opened and played without changing: the
  // teacher's app, not theirs, so never a card (revision 0).
  const untouchedStarter = await app(lehua, "Starter Maze", NOW - 8 * DAY, {
    vibecodeStarterUsedAt: NOW - 8 * DAY,
  });
  await t.run((ctx) =>
    ctx.db.patch(untouchedStarter.artifactId, { revision: 0 }),
  );
  const recent = await app(hoku, "Bouncing Sun", NOW - 2 * DAY);
  const neverPlayed = await app(lehua, "Volcano", NOW - DAY);

  // Star Painter: App designer requests every two minutes through
  // yesterday's 30 minutes, each replied half a minute later, so most of its
  // time is building and its playing time falls below Bouncing Sun's.
  const turns: ["user" | "assistant", number][] = [];
  for (let minute = 1; minute <= 27; minute += 2) {
    turns.push(["user", NOW - DAY + minute * MIN]);
    turns.push(["assistant", NOW - DAY + (minute + 0.5) * MIN]);
  }
  for (const [role, at] of turns) {
    vi.setSystemTime(at);
    await t.run((ctx) =>
      ctx.db.insert("messages", {
        sessionId: oldFavorite.sessionId,
        role,
        content: "fixture",
        flagged: false,
        thread: "designer",
      }),
    );
  }
  vi.setSystemTime(NOW);

  const play = (
    userId: Id<"users">,
    target: App,
    from: number,
    minutes: number,
    tracking: "touched" | "untouched" | "untracked" = "touched",
  ) => {
    const to = from + minutes * MIN;
    return t.run((ctx) =>
      ctx.db.insert("appPlaySessions", {
        userId,
        institutionId,
        sessionId: target.sessionId,
        artifactId: target.artifactId,
        surface: "native",
        startedAt: from,
        lastActiveAt: to,
        endedAt: to,
        resumes: 0,
        ...(tracking === "untracked"
          ? {}
          : {
              interactionTracked: true as const,
              activeMs: tracking === "touched" ? to - from : 0,
              ...(tracking === "touched" ? { lastInteractionAt: to } : {}),
            }),
      }),
    );
  };
  await play(hoku, oldFavorite, NOW - DAY, 30);
  await play(hoku, recent, NOW - DAY, 10);
  await play(lehua, root, NOW - 3 * DAY, 15);
  await play(lehua, copy, NOW - 2 * DAY, 5);
  await play(hoku, onlyLastMonth, NOW - 10 * DAY, 45);
  await play(hoku, untrackedOnly, NOW - DAY, 60, "untracked");
  await play(hoku, untouchedOnly, NOW - DAY, 60, "untouched");
  await play(lehua, archived, NOW - DAY, 50);
  await play(lehua, untouchedStarter, NOW - DAY, 40);

  return {
    teacherId,
    otherTeacherId,
    hoku,
    lehua,
    oldFavorite,
    recent,
    root,
    copy,
    neverPlayed,
    onlyLastMonth,
    untouchedStarter,
    archived,
  };
}

describe("scholarBuiltApps.playedForScholars", () => {
  test("finds every app on screen in the window, most on-screen time first", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const asTeacher = await asUser(t, w.teacherId);

    const week = await asTeacher.query(api.scholarBuiltApps.playedForScholars, {
      scholarIds: [w.hoku, w.lehua],
      now: NOW,
      window: "week",
    });
    // The untouched starter copy passes the cheap gate (no code is read
    // here); its card read drops it (below).
    expect(week.map((p) => [p.sessionId, p.onScreenMs / MIN])).toEqual([
      [w.untouchedStarter.sessionId, 40],
      [w.oldFavorite.sessionId, 30],
      // The lineage's 15 + 5 minutes, on its card (the copy).
      [w.copy.sessionId, 20],
      [w.recent.sessionId, 10],
    ]);
    // Never played, untracked only, untouched only and archived apps are
    // absent, and so is the lineage's root (its card is the copy).

    const all = await asTeacher.query(api.scholarBuiltApps.playedForScholars, {
      scholarIds: [w.hoku, w.lehua],
      now: NOW,
      window: "all",
    });
    expect(all.map((p) => p.sessionId)).toEqual([
      w.onlyLastMonth.sessionId,
      w.untouchedStarter.sessionId,
      w.oldFavorite.sessionId,
      w.copy.sessionId,
      w.recent.sessionId,
    ]);
  });

  test("narrows to one scholar and by learning contract", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const asTeacher = await asUser(t, w.teacherId);

    const hokuOnly = await asTeacher.query(
      api.scholarBuiltApps.playedForScholars,
      { scholarIds: [w.hoku], now: NOW, window: "week" },
    );
    expect(hokuOnly.map((p) => p.sessionId)).toEqual([
      w.oldFavorite.sessionId,
      w.recent.sessionId,
    ]);

    const withContract = await asTeacher.query(
      api.scholarBuiltApps.playedForScholars,
      {
        scholarIds: [w.hoku, w.lehua],
        now: NOW,
        window: "week",
        learningContract: "with",
      },
    );
    expect(withContract.map((p) => p.sessionId)).toEqual([
      w.copy.sessionId,
    ]);
    const without = await asTeacher.query(
      api.scholarBuiltApps.playedForScholars,
      {
        scholarIds: [w.hoku, w.lehua],
        now: NOW,
        window: "week",
        learningContract: "without",
      },
    );
    expect(without.map((p) => p.sessionId)).toEqual([
      w.untouchedStarter.sessionId,
      w.oldFavorite.sessionId,
      w.recent.sessionId,
    ]);
  });

  test("its on-screen time is the row bar's building plus playing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const asTeacher = await asUser(t, w.teacherId);

    const week = await asTeacher.query(api.scholarBuiltApps.playedForScholars, {
      scholarIds: [w.hoku, w.lehua],
      now: NOW,
      window: "week",
    });
    const cards = week.filter((p) => p.sessionId !== w.untouchedStarter.sessionId);
    for (const { sessionId, onScreenMs } of cards) {
      const row = await asTeacher.query(api.scholarBuiltApps.appRowTime, {
        sessionId,
        now: NOW,
        window: "week",
      });
      expect(row!.time.buildingMs + row!.time.playingMs).toBe(onScreenMs);
    }
  });

  test("the page's order: playing time from each row's own read, not on-screen time", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const asTeacher = await asUser(t, w.teacherId);

    const week = await asTeacher.query(api.scholarBuiltApps.playedForScholars, {
      scholarIds: [w.hoku, w.lehua],
      now: NOW,
      window: "week",
    });
    const times = new Map<string, { buildingMs: number; playingMs: number }>();
    for (const { sessionId } of week) {
      const row = await asTeacher.query(api.scholarBuiltApps.appRowTime, {
        sessionId,
        now: NOW,
        window: "week",
      });
      // The untouched starter copy is not an app the caller can read.
      if (row) times.set(sessionId, row.time);
    }
    const star = times.get(w.oldFavorite.sessionId)!;
    expect(star.buildingMs + star.playingMs).toBe(30 * MIN);
    expect(star.playingMs).toBeLessThan(10 * MIN);

    const order = sortByPlaying(
      week.filter((p) => times.has(p.sessionId)),
      (p) => times.get(p.sessionId),
      (p) => p.onScreenMs,
    ).map((p) => p.sessionId);
    // On screen it led (30 min); by playing it falls behind the copy (20)
    // and Bouncing Sun (10).
    expect(order).toEqual([
      w.copy.sessionId,
      w.recent.sessionId,
      w.oldFavorite.sessionId,
    ]);
  });

  test("appCard: the list's card for a shown row, null when it is not one", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const asTeacher = await asUser(t, w.teacherId);
    const card = (sessionId: Id<"sessions">) =>
      asTeacher.query(api.scholarBuiltApps.appCard, { sessionId });

    expect(await card(w.oldFavorite.sessionId)).toMatchObject({
      sessionId: w.oldFavorite.sessionId,
      title: "Star Painter",
      builder: { id: w.hoku, name: "Hoku Makani" },
      archivedAt: null,
    });
    // The lineage shows on its copy; the root is not a card.
    expect(await card(w.copy.sessionId)).toMatchObject({ hasLearningContract: true });
    expect(await card(w.root.sessionId)).toBeNull();
    // A starter copy nobody changed is the teacher's app.
    expect(await card(w.untouchedStarter.sessionId)).toBeNull();
    // An archived app still has its card, marked archived.
    expect((await card(w.archived.sessionId))?.archivedAt).toBe(NOW - DAY);

    const asOther = await asUser(t, w.otherTeacherId);
    expect(
      await asOther.query(api.scholarBuiltApps.appCard, {
        sessionId: w.oldFavorite.sessionId,
      }),
    ).toBeNull();
  });

  test("another school's teacher cannot read these scholars", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const asOther = await asUser(t, w.otherTeacherId);
    await expect(
      asOther.query(api.scholarBuiltApps.playedForScholars, {
        scholarIds: [w.hoku],
        now: NOW,
        window: "week",
      }),
    ).rejects.toThrow();
  });
});
