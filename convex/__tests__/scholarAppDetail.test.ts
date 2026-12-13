// The teacher Apps page's per-app detail (scholarBuiltApps.appDetail): building
// vs playing time over a free-play lineage (lib/appTime.ts), the activity's
// learning contract, and the same time in the staff aide's transcript read.
import { convexTest } from "convex-test";
import { afterAll, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { readSessionTranscript } from "../lib/scholarReads";
import { timeZoneForInstitution } from "../lib/institutionTime";
import { dayKeyForTimezone } from "../../shared/institutionDay";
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

// Message rows take their _creationTime from the clock, so the transcript is
// written at the instants it names.
vi.useFakeTimers({ toFake: ["Date"] });
afterAll(() => vi.useRealTimers());

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.UTC(2026, 10, 23, 22, 0);
const D1 = NOW - DAY;
const D10 = NOW - 10 * DAY;
const D20 = NOW - 20 * DAY;
const EDGE = NOW - 7 * DAY;
const HTML = "<html><body>rocket</body></html>";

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

async function seedWorld(t: T) {
  vi.setSystemTime(D20 - DAY);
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
  const scholarId = await seedScholarInInstitution(t, {
    institutionId,
    name: "Hoku Makani",
    username: "hoku",
  });
  const ids = await t.run(async (ctx) => {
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
    const activityId = await ctx.db.insert("activities", {
      lessonId,
      title: "Rocket Launch",
      kind: "vibecode",
      order: 0,
      buildContract: {
        gate: " Understand escape velocity ",
        invariants: ["Gravity weakens with distance", "  "],
        freedoms: ["The rocket's look", "The planet"],
      },
    });
    const app = async (extra: Record<string, unknown>) => {
      const sessionId = await ctx.db.insert("sessions", {
        userId: scholarId,
        institutionId,
        title: "Rocket",
        sessionMode: "vibecode",
        isArchived: false,
        activityId,
        unitId,
        lessonId,
        ...extra,
      });
      const artifactId = await ctx.db.insert("artifacts", {
        sessionId,
        title: "Rocket",
        content: HTML,
        lastEditedBy: "ai",
        revision: 3,
        type: "code",
        language: "html",
      });
      return { sessionId, artifactId };
    };
    const root = await app({});
    const copy = await app({ freePlay: true, freePlayOf: root.sessionId });
    // A free build with no activity, and a plain chat with no app.
    const freeBuildId = await ctx.db.insert("sessions", {
      userId: scholarId,
      institutionId,
      title: "Volcano",
      sessionMode: "vibecode",
      isArchived: false,
    });
    await ctx.db.insert("artifacts", {
      sessionId: freeBuildId,
      title: "Volcano",
      content: HTML,
      lastEditedBy: "ai",
      revision: 1,
      type: "code",
      language: "html",
    });
    const chatId = await ctx.db.insert("sessions", {
      userId: scholarId,
      institutionId,
      title: "Fractions chat",
      isArchived: false,
    });
    const rehearsalId = await ctx.db.insert("sessions", {
      userId: teacherId,
      institutionId,
      title: "Rocket rehearsal",
      sessionMode: "vibecode",
      isArchived: false,
      activityId,
      isTestDrive: true,
    });
    await ctx.db.insert("artifacts", {
      sessionId: rehearsalId,
      title: "Rocket",
      content: HTML,
      lastEditedBy: "ai",
      revision: 1,
      type: "code",
      language: "html",
    });
    return { unitId, lessonId, activityId, root, copy, freeBuildId, chatId, rehearsalId };
  });
  return {
    institutionId,
    otherInstitutionId,
    teacherId,
    otherTeacherId,
    scholarId,
    ...ids,
  };
}

type World = Awaited<ReturnType<typeof seedWorld>>;

/** Play rows and turns across the lineage, laid out so every number below is
 *  worked by hand. */
async function seedHistory(t: T, w: World) {
  const play = (
    target: { sessionId: Id<"sessions">; artifactId: Id<"artifacts"> },
    from: number,
    to: number,
    tracking: "touched" | "untouched" | "untracked",
  ) =>
    t.run((ctx) =>
      ctx.db.insert("appPlaySessions", {
        userId: w.scholarId,
        institutionId: w.institutionId,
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
  // Root, 10 days ago: 30 min on screen.
  await play(w.root, D10, D10 + 30 * MIN, "touched");
  // Root, across the 7-day edge: 30 min, 20 of them inside the last 7 days.
  await play(w.root, EDGE - 10 * MIN, EDGE + 20 * MIN, "touched");
  // Root, 20 days ago, from a build that recorded no touches: 40 min.
  await play(w.root, D20, D20 + 40 * MIN, "untracked");
  // Copy, yesterday: 20 min on screen.
  await play(w.copy, D1, D1 + 20 * MIN, "touched");
  // Copy, yesterday: the app came up on a locked BunnyPad, untouched.
  await play(w.copy, D1 + 30 * MIN, D1 + 60 * MIN, "untouched");

  const turns: {
    sessionId: Id<"sessions">;
    role: "user" | "assistant";
    at: number;
    thread?: "designer" | "tutor";
    byStaff?: true;
  }[] = [
    // Root, 10 days ago: an Edit request at +5, replied at +5:30 → 4 to 6:30
    // (2.5 min building). Unstamped rows are designer turns.
    { sessionId: w.root.sessionId, role: "user", at: D10 + 5 * MIN },
    { sessionId: w.root.sessionId, role: "assistant", at: D10 + 5.5 * MIN },
    // Copy, yesterday: an Edit request at +2, replied at +2:30 → 1 to 3:30
    // (2.5 min building).
    {
      sessionId: w.copy.sessionId,
      role: "user",
      at: D1 + 2 * MIN,
      thread: "designer",
    },
    {
      sessionId: w.copy.sessionId,
      role: "assistant",
      at: D1 + 2.5 * MIN,
      thread: "designer",
    },
    // A Play-mode chat with the tutor at +10 is playing, not building.
    {
      sessionId: w.copy.sessionId,
      role: "user",
      at: D1 + 10 * MIN,
      thread: "tutor",
    },
    {
      sessionId: w.copy.sessionId,
      role: "assistant",
      at: D1 + 10.5 * MIN,
      thread: "tutor",
    },
    // A teacher typing in the scholar's session is not the scholar's request.
    {
      sessionId: w.copy.sessionId,
      role: "user",
      at: D1 + 15 * MIN,
      byStaff: true,
    },
  ];
  for (const turn of turns) {
    vi.setSystemTime(turn.at);
    await t.run((ctx) =>
      ctx.db.insert("messages", {
        sessionId: turn.sessionId,
        role: turn.role,
        content: "fixture",
        flagged: false,
        ...(turn.thread ? { thread: turn.thread } : {}),
        ...(turn.byStaff ? { byStaff: true } : {}),
      }),
    );
  }
  vi.setSystemTime(NOW);
}

describe("scholarBuiltApps.appDetail", () => {
  test("splits building from playing over the lineage, with the 7-day window and untracked time apart", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedHistory(t, w);
    const asTeacher = await asUser(t, w.teacherId);

    const detail = await asTeacher.query(api.scholarBuiltApps.appDetail, {
      sessionId: w.copy.sessionId,
      now: NOW,
    });
    expect(detail).not.toBeNull();
    expect(detail!.sessionId).toBe(w.copy.sessionId);
    expect(detail!.time).toMatchObject({
      // On screen 30 + 30 + 20 = 80 min; building 2.5 + 2.5. The tutor chat
      // and the staff turn add nothing; the untouched row is skipped.
      total: { buildingMs: 5 * MIN, playingMs: 75 * MIN },
      // Yesterday's 20 min plus the 20 min inside the edge.
      last7Days: { buildingMs: 2.5 * MIN, playingMs: 37.5 * MIN },
      countedSince: D10,
      untrackedOnScreenMs: 40 * MIN,
    });
    // Day by day: 14 school-local days ending today, oldest first. Every row
    // here sits mid-day in the school's zone, so each lands on one day.
    const timeZone = await t.run((ctx) =>
      timeZoneForInstitution(ctx, w.institutionId),
    );
    const days = detail!.time.days;
    expect(days).toHaveLength(14);
    expect(days[13].dayKey).toBe(dayKeyForTimezone(NOW, timeZone));
    const on = (at: number) =>
      days.find((day) => day.dayKey === dayKeyForTimezone(at, timeZone));
    expect(on(D1)).toMatchObject({ buildingMs: 2.5 * MIN, playingMs: 17.5 * MIN });
    expect(on(D10)).toMatchObject({ buildingMs: 2.5 * MIN, playingMs: 27.5 * MIN });
    expect(on(EDGE)).toMatchObject({ buildingMs: 0, playingMs: 30 * MIN });
    // The untracked row (20 days ago) is outside the 14 days and never counts.
    expect(days.reduce((sum, day) => sum + day.buildingMs + day.playingMs, 0)).toBe(
      80 * MIN,
    );
  });

  test("counts play after an hour-floored clock: `now` only places window starts", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    // The page floors its clock to the hour; the scholar has been playing
    // for the 15 minutes since, and the row is still open.
    const floored = NOW;
    const started = floored + 10 * MIN;
    await t.run((ctx) =>
      ctx.db.insert("appPlaySessions", {
        userId: w.scholarId,
        institutionId: w.institutionId,
        sessionId: w.copy.sessionId,
        artifactId: w.copy.artifactId,
        surface: "native",
        startedAt: started,
        lastActiveAt: started + 15 * MIN,
        resumes: 0,
        interactionTracked: true,
        activeMs: 15 * MIN,
        lastInteractionAt: started + 15 * MIN,
      }),
    );
    vi.setSystemTime(started + 15 * MIN);
    const asTeacher = await asUser(t, w.teacherId);

    const detail = await asTeacher.query(api.scholarBuiltApps.appDetail, {
      sessionId: w.copy.sessionId,
      now: floored,
    });
    expect(detail!.time.last7Days).toEqual({ buildingMs: 0, playingMs: 15 * MIN });
    expect(detail!.time.total).toEqual({ buildingMs: 0, playingMs: 15 * MIN });
    expect(detail!.time.countedSince).toBe(started);
  });

  test("maps the activity's learning contract", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    vi.setSystemTime(NOW);
    const asTeacher = await asUser(t, w.teacherId);

    const detail = await asTeacher.query(api.scholarBuiltApps.appDetail, {
      sessionId: w.root.sessionId,
      now: NOW,
    });
    expect(detail!.learningContract).toEqual({
      activityId: w.activityId,
      activityTitle: "Rocket Launch",
      unitId: w.unitId,
      lessonId: w.lessonId,
      shape: "mission",
      mission: "Understand escape velocity",
      mustBeTrue: ["Gravity weakens with distance"],
      scholarOwns: ["The rocket's look", "The planet"],
      world: null,
      question: null,
      limits: [],
    });
    // No history yet: zero time, nothing counted, no picture.
    expect(detail!.time).toMatchObject({
      total: { buildingMs: 0, playingMs: 0 },
      last7Days: { buildingMs: 0, playingMs: 0 },
      countedSince: null,
      untrackedOnScreenMs: 0,
    });
    expect(detail!.time.days.every((day) => day.buildingMs + day.playingMs === 0)).toBe(
      true,
    );
    expect(detail!.snapshotUrl).toBeNull();

    // A free build has no activity, so no contract.
    const free = await asTeacher.query(api.scholarBuiltApps.appDetail, {
      sessionId: w.freeBuildId,
      now: NOW,
    });
    expect(free).not.toBeNull();
    expect(free!.learningContract).toBeNull();
  });

  test("shows the newest saved frame, falling back through the lineage", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    vi.setSystemTime(NOW - 2 * MIN);
    // The frame rides on the root session's turn; the copy (the card) has none.
    const storageId = await t.run(async (ctx) => {
      const id = await ctx.storage.store(new Blob(["jpeg"], { type: "image/jpeg" }));
      await ctx.db.insert("messages", {
        sessionId: w.root.sessionId,
        role: "user",
        content: "fixture",
        flagged: false,
        appSnapshotStorageId: id,
      });
      // A newer turn with no frame does not hide it.
      await ctx.db.insert("messages", {
        sessionId: w.root.sessionId,
        role: "assistant",
        content: "fixture",
        flagged: false,
      });
      return id;
    });
    vi.setSystemTime(NOW);
    const asTeacher = await asUser(t, w.teacherId);
    const expected = await t.run((ctx) => ctx.storage.getUrl(storageId));

    const detail = await asTeacher.query(api.scholarBuiltApps.appDetail, {
      sessionId: w.copy.sessionId,
      now: NOW,
    });
    expect(detail!.snapshotUrl).toBe(expected);
  });

  test("is null for a session that is not a scholar-built app", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    vi.setSystemTime(NOW);
    const asTeacher = await asUser(t, w.teacherId);
    for (const sessionId of [w.chatId, w.rehearsalId]) {
      expect(
        await asTeacher.query(api.scholarBuiltApps.appDetail, {
          sessionId,
          now: NOW,
        }),
      ).toBeNull();
    }
  });

  test("is null, never a throw, for a teacher at another school", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    vi.setSystemTime(NOW);
    const asOtherTeacher = await asUser(t, w.otherTeacherId);
    // Every row on the Apps page subscribes: one out-of-reach app must
    // return null, not take the page down.
    for (const read of [
      () =>
        asOtherTeacher.query(api.scholarBuiltApps.appDetail, {
          sessionId: w.root.sessionId,
          now: NOW,
        }),
      () =>
        asOtherTeacher.query(api.scholarBuiltApps.appRowTime, {
          sessionId: w.root.sessionId,
          now: NOW,
          window: "all",
        }),
    ]) {
      expect(await read()).toBeNull();
    }
  });

  test("leaves out a school the scholar has left (TRA-637)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedHistory(t, w);
    expect(w.otherInstitutionId).toBeDefined();
    expect(w.otherInstitutionId).not.toBe(w.institutionId);
    // An app built at the scholar's former school, and a stray play row on
    // the current app stamped with that school.
    const formerApp = await t.run(async (ctx) => {
      const sessionId = await ctx.db.insert("sessions", {
        userId: w.scholarId,
        institutionId: w.otherInstitutionId,
        title: "Old school app",
        sessionMode: "vibecode",
        isArchived: false,
      });
      await ctx.db.insert("artifacts", {
        sessionId,
        title: "Old school app",
        content: HTML,
        lastEditedBy: "ai",
        revision: 1,
        type: "code",
        language: "html",
      });
      await ctx.db.insert("appPlaySessions", {
        userId: w.scholarId,
        institutionId: w.otherInstitutionId,
        sessionId: w.copy.sessionId,
        artifactId: w.copy.artifactId,
        surface: "native",
        startedAt: D1 + 2 * 60 * MIN,
        lastActiveAt: D1 + 3 * 60 * MIN,
        endedAt: D1 + 3 * 60 * MIN,
        resumes: 0,
        interactionTracked: true,
        activeMs: 60 * MIN,
        lastInteractionAt: D1 + 3 * 60 * MIN,
      });
      return sessionId;
    });
    const asTeacher = await asUser(t, w.teacherId);
    expect(
      await asTeacher.query(api.scholarBuiltApps.appDetail, {
        sessionId: formerApp,
        now: NOW,
      }),
    ).toBeNull();
    // The stray former-school hour is not added to the current app.
    const detail = await asTeacher.query(api.scholarBuiltApps.appDetail, {
      sessionId: w.copy.sessionId,
      now: NOW,
    });
    expect(detail!.time.total).toEqual({ buildingMs: 5 * MIN, playingMs: 75 * MIN });
  });

  test("a request the app itself sent is not the scholar's building", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("appPlaySessions", {
        userId: w.scholarId,
        institutionId: w.institutionId,
        sessionId: w.copy.sessionId,
        artifactId: w.copy.artifactId,
        surface: "native",
        startedAt: D1,
        lastActiveAt: D1 + 20 * MIN,
        endedAt: D1 + 20 * MIN,
        resumes: 0,
        interactionTracked: true,
        activeMs: 20 * MIN,
        lastInteractionAt: D1 + 20 * MIN,
      }),
    );
    vi.setSystemTime(D1 + 5 * MIN);
    await t.run((ctx) =>
      ctx.db.insert("messages", {
        sessionId: w.copy.sessionId,
        role: "user",
        content: "fixture",
        flagged: false,
        inputModality: "app",
      }),
    );
    vi.setSystemTime(NOW);
    const asTeacher = await asUser(t, w.teacherId);
    const detail = await asTeacher.query(api.scholarBuiltApps.appDetail, {
      sessionId: w.copy.sessionId,
      now: NOW,
    });
    expect(detail!.time.total).toEqual({ buildingMs: 0, playingMs: 20 * MIN });
  });

  test("appRowTime reads one window and the frame, matching the drawer", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedHistory(t, w);
    const asTeacher = await asUser(t, w.teacherId);
    const detail = await asTeacher.query(api.scholarBuiltApps.appDetail, {
      sessionId: w.copy.sessionId,
      now: NOW,
    });
    for (const window of ["week", "all"] as const) {
      const row = await asTeacher.query(api.scholarBuiltApps.appRowTime, {
        sessionId: w.copy.sessionId,
        now: NOW,
        window,
      });
      expect(row!.time).toEqual(
        window === "week" ? detail!.time.last7Days : detail!.time.total,
      );
      expect(row!.snapshotUrl).toBe(detail!.snapshotUrl);
    }
  });
});

describe("readSessionTranscript appTime", () => {
  test("carries the app's time in whole minutes when the caller passes its clock", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedHistory(t, w);
    const timeZone = await t.run((ctx) =>
      timeZoneForInstitution(ctx, w.institutionId),
    );

    const transcript = await t.run((ctx) =>
      readSessionTranscript(ctx, w.scholarId, {
        sessionId: w.copy.sessionId,
        now: NOW,
      }),
    );
    expect(transcript?.appTime).toMatchObject({
      total: { buildingMinutes: 5, playingMinutes: 75 },
      last7Days: { buildingMinutes: 3, playingMinutes: 38 },
      countedSinceLocalDay: dayKeyForTimezone(D10, timeZone),
      untrackedOnScreenMinutes: 40,
    });
    expect(transcript?.appTime?.meaning).toMatch(/Edit mode/);
    // The activity's mission, under the same labels as the Apps page.
    expect(transcript?.activityMission).toEqual({
      mission: "Understand escape velocity",
      mustBeTrue: ["Gravity weakens with distance"],
      scholarOwns: ["The rocket's look", "The planet"],
    });

    // No clock, no appTime; and a chat holds no app.
    const unclocked = await t.run((ctx) =>
      readSessionTranscript(ctx, w.scholarId, { sessionId: w.copy.sessionId }),
    );
    expect(unclocked).not.toHaveProperty("appTime");
    const chat = await t.run((ctx) =>
      readSessionTranscript(ctx, w.scholarId, {
        sessionId: w.chatId,
        now: NOW,
      }),
    );
    expect(chat).not.toHaveProperty("appTime");
  });
});
