import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  COME_OVER_ALERT_KIND,
  comeOverDedupKey,
  comeOverOffHoursDedupKey,
} from "../comeOverAlert";
import { DEDUP_WINDOW_MS } from "../alerts";
import { comeOverSilencesChatAlerts } from "../lib/observerShared";
import {
  grantInstitutionMembership,
  seedScholarInInstitution,
  seedTestInstitution,
} from "./institutionTestHelpers";

/**
 * The come-over page (convex/comeOverAlert.ts): who it reaches, when it
 * stays quiet, and how it keeps a teacher to one message per session. The
 * observer grounds the quote before it calls `raise`
 * (lib/__tests__/comeOver.test.ts covers that gate).
 */

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

type T = ReturnType<typeof convexTest>;

const WHY = "The task needs a bird feeder to watch, and they don't have one.";
const QUOTE = "there is no feeder here";

async function seedTeacher(
  t: T,
  institutionId: Id<"institutions">,
  slackUserId: string,
  name: string,
): Promise<Id<"users">> {
  const id = await t.run((ctx) =>
    ctx.db.insert("users", {
      name,
      username: `${name.toLowerCase()}-${slackUserId.toLowerCase()}`,
      role: "teacher",
      institutionId,
      slackUserId,
    }),
  );
  await grantInstitutionMembership(t, id, institutionId, "teacher");
  return id;
}

async function seedWorld(
  t: T,
  opts: {
    session?: Partial<Doc<"sessions">>;
    /** The assignment's teacher belongs to another school. */
    assignmentTeacherElsewhere?: boolean;
    /** No activity, unit or assignment: open chat or a Quest plan. */
    bare?: boolean;
  } = {},
) {
  const institutionId = await seedTestInstitution(t, { slug: "home-school" });
  const otherInstitutionId = await seedTestInstitution(t, {
    slug: "other-school",
    isPrimary: false,
  });
  const scholarId = await seedScholarInInstitution(t, {
    institutionId,
    name: "Ana Reyes",
  });
  const unitTeacherId = await seedTeacher(t, institutionId, "UUNIT01", "Una");
  const assignmentTeacherId = await seedTeacher(
    t,
    opts.assignmentTeacherElsewhere ? otherInstitutionId : institutionId,
    "UASSIGN01",
    "Asa",
  );
  const sessionId = await t.run(async (ctx) => {
    await ctx.db.insert("alertChannel", {
      slackChannelId: "C_HOME",
      linkedBy: unitTeacherId,
      linkedAt: Date.now(),
      institutionId,
      role: "scoped",
    });
    await ctx.db.insert("alertChannel", {
      slackChannelId: "C_OTHER",
      linkedBy: unitTeacherId,
      linkedAt: Date.now(),
      institutionId: otherInstitutionId,
      role: "scoped",
    });
    if (opts.bare) {
      return await ctx.db.insert("sessions", {
        userId: scholarId,
        institutionId,
        title: "Birds near school",
        isArchived: false,
        ...opts.session,
      });
    }
    const unitId = await ctx.db.insert("units", {
      teacherId: unitTeacherId,
      institutionId,
      title: "Backyard science",
      isActive: true,
    });
    const activityId = await ctx.db.insert("activities", {
      title: "Watch a Bird Feeder",
      kind: "online",
      order: 0,
    });
    const assignmentId = await ctx.db.insert("assignments", {
      teacherId: assignmentTeacherId,
      unitId,
      scholarIds: [scholarId],
      startedAt: Date.now(),
    });
    return await ctx.db.insert("sessions", {
      userId: scholarId,
      institutionId,
      unitId,
      activityId,
      assignmentId,
      title: "My bird tally",
      isArchived: false,
      ...opts.session,
    });
  });
  return { institutionId, scholarId, sessionId };
}

function raise(t: T, sessionId: Id<"sessions">, extra: { spoken?: boolean; turnAt?: number } = {}) {
  return t.mutation(internal.comeOverAlert.raise, {
    sessionId,
    why: WHY,
    quote: QUOTE,
    ...extra,
  });
}

async function comeOverAlerts(t: T) {
  return await t.run((ctx) =>
    ctx.db
      .query("alerts")
      .filter((q) => q.eq(q.field("kind"), COME_OVER_ALERT_KIND))
      .collect(),
  );
}

/** The captured outbound Slack calls: the scheduled postNow args. */
async function slackPosts(t: T) {
  const jobs = await t.run((ctx) =>
    ctx.db.system.query("_scheduled_functions").collect(),
  );
  return jobs
    .filter((j) => j.name.includes("slackNotifications") && j.name.includes("postNow"))
    .map((j) => j.args[0] as { channelId: string; text: string });
}

describe("come-over page", () => {
  test("posts once to the school's channel, naming the assignment's teacher", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    expect(await raise(t, w.sessionId)).toBe("posted");

    const [alert] = await comeOverAlerts(t);
    expect(alert).toMatchObject({
      kind: "come_over",
      severity: "warning",
      source: "observer",
      scholarId: w.scholarId,
      sessionId: w.sessionId,
      dedupKey: comeOverDedupKey(w.sessionId),
      title: "Ana Reyes may need you in “Watch a Bird Feeder”",
    });
    const posts = await slackPosts(t);
    expect(posts.map((p) => p.channelId)).toEqual(["C_HOME"]);
    expect(posts[0].text).toContain("🙋 **Ana Reyes may need you in “Watch a Bird Feeder”**");
    expect(posts[0].text).toContain(`<@UASSIGN01> ${WHY}`);
    expect(posts[0].text).toContain(`Ana wrote “${QUOTE}”.`);
    expect(posts[0].text).toContain(`/scholar/${w.sessionId}?remote=${w.scholarId}`);
    expect(posts[0].text).not.toContain("<@UUNIT01>");
  });

  test("names the unit's teacher when the assignment's teacher is at another school", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t, { assignmentTeacherElsewhere: true });
    expect(await raise(t, w.sessionId)).toBe("posted");
    const [post] = await slackPosts(t);
    expect(post.channelId).toBe("C_HOME");
    expect(post.text).toContain("<@UUNIT01>");
    expect(post.text).not.toContain("<@UASSIGN01>");
  });

  test("a session with no owning teacher still pages the channel, without a mention", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t, { bare: true });
    expect(await raise(t, w.sessionId)).toBe("posted");
    const [post] = await slackPosts(t);
    expect(post.text).toContain("Ana Reyes may need you in “Birds near school”");
    expect(post.text).not.toContain("<@");
  });

  test("says when the child's words came through voice typing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await raise(t, w.sessionId, { spoken: true });
    const [post] = await slackPosts(t);
    expect(post.text).toContain(
      `Ana said, through voice typing (so it may be misheard), “${QUOTE}”.`,
    );
  });

  test("one page per session per 12 hours", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    expect(await raise(t, w.sessionId)).toBe("posted");
    expect(await raise(t, w.sessionId)).toBe("already_posted");
    expect(await comeOverAlerts(t)).toHaveLength(1);
    expect(await slackPosts(t)).toHaveLength(1);

    // Once the window has passed, the session can page again.
    const [first] = await comeOverAlerts(t);
    await t.run((ctx) =>
      ctx.db.patch(first._id, { createdAt: Date.now() - DEDUP_WINDOW_MS - 1 }),
    );
    expect(await raise(t, w.sessionId)).toBe("posted");
    expect(await slackPosts(t)).toHaveLength(2);
  });

  test("a page about one session never blocks another's", async () => {
    const t = convexTest(schema, modules);
    const a = await seedWorld(t);
    const b = await t.run((ctx) =>
      ctx.db.insert("sessions", {
        userId: a.scholarId,
        institutionId: a.institutionId,
        title: "Another session",
        isArchived: false,
      }),
    );
    expect(await raise(t, a.sessionId)).toBe("posted");
    expect(await raise(t, b)).toBe("posted");
    expect(await slackPosts(t)).toHaveLength(2);
  });

  test.each([
    ["a test drive (a teacher's rehearsal)", { isTestDrive: true }],
    ["a seeded exemplar", { seedExemplar: true }],
    ["an archived session", { isArchived: true }],
    ["an offline record", { isOffline: true }],
  ])("never pages for %s", async (_label, session) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t, { session });
    expect(await raise(t, w.sessionId)).toBe("skipped");
    expect(await comeOverAlerts(t)).toHaveLength(0);
    expect(await slackPosts(t)).toHaveLength(0);
  });

  test("an archived session still pages about a turn written just before it was put away", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t, { session: { isArchived: true } });
    // The child asked for help two minutes ago; the read ran after the archive.
    expect(await raise(t, w.sessionId, { turnAt: Date.now() - 2 * 60_000 })).toBe("posted");
    expect(await slackPosts(t)).toHaveLength(1);
  });

  test("an archived session does not page about an old turn", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t, { session: { isArchived: true } });
    expect(await raise(t, w.sessionId, { turnAt: Date.now() - 3 * 60 * 60_000 })).toBe("skipped");
    expect(await slackPosts(t)).toHaveLength(0);
  });

  test.each([
    ["free play (a child with nothing to do is a yes)", { freePlay: true }],
    ["a finished activity (finishing changes no rules)", { activityCompletedAt: Date.now() }],
  ])("still pages for %s", async (_label, session) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t, { session });
    expect(await raise(t, w.sessionId)).toBe("posted");
    expect(await slackPosts(t)).toHaveLength(1);
  });

  test("a scholar with no school has no channel to page", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t, { bare: true });
    await t.run(async (ctx) => {
      await ctx.db.patch(w.scholarId, { institutionId: undefined });
      await ctx.db.patch(w.sessionId, { institutionId: undefined });
    });
    expect(await raise(t, w.sessionId)).toBe("skipped");
    expect(await comeOverAlerts(t)).toHaveLength(0);
  });
});

describe("no double page", () => {
  test("an alert raised with postToSlack false is recorded and never posted", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    const stuck = {
      kind: "chat_stuck",
      severity: "warning" as const,
      title: "Ana Reyes looks stuck",
      body: "Going in circles on the tally.",
      source: "observer",
      audience: "institution" as const,
      scholarId: w.scholarId,
      sessionId: w.sessionId,
    };
    const alertId = await t.mutation(internal.alerts.raise, {
      ...stuck,
      dedupKey: `chat_stuck:${w.scholarId}:${w.sessionId}`,
      postToSlack: false,
    });
    expect(alertId).toBeTruthy();
    const row = await t.run((ctx) => ctx.db.get(alertId!));
    expect(row?.kind).toBe("chat_stuck");
    expect(await slackPosts(t)).toHaveLength(0);

    // The same alert without the flag does post: the channel is reachable.
    await t.mutation(internal.alerts.raise, { ...stuck, dedupKey: "control" });
    expect(await slackPosts(t)).toHaveLength(1);
  });
});

/**
 * School hours (Andy, 2026-12-06): a page posts only inside the school's own
 * school day. The fixture school runs 08:00 to 15:00, Monday to Friday, on
 * Chicago time, so a Hawaii clock would get these cases wrong.
 */
describe("come-over pages keep to school hours", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // December 2026, Chicago on CST (UTC-6).
  const WED_7_30AM = Date.parse("2026-12-09T13:30:00Z");
  const WED_10AM = Date.parse("2026-12-09T16:00:00Z"); // 06:00 in Honolulu
  const WED_7PM = Date.parse("2026-12-10T01:00:00Z");
  const SAT_10AM = Date.parse("2026-12-12T16:00:00Z");

  function at(ms: number) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(ms);
  }

  async function seedSchoolHours(t: T, institutionId: Id<"institutions">) {
    await t.run(async (ctx) => {
      await ctx.db.patch(institutionId, { timeZone: "America/Chicago" });
      const periodId = await ctx.db.insert("reportingPeriods", {
        label: "Fall term",
        startsAt: 0,
        endsAt: Number.MAX_SAFE_INTEGER,
        status: "open",
        institutionId,
      });
      await ctx.db.insert("scheduleBlocks", {
        periodId,
        key: "day",
        label: "School day",
        startLocal: "08:00",
        endLocal: "15:00",
        weekdays: [1, 2, 3, 4, 5],
        order: 0,
      });
    });
  }

  async function scheduledWorld(t: T) {
    const w = await seedWorld(t);
    await seedSchoolHours(t, w.institutionId);
    return w;
  }

  test("a yes during the school day posts", async () => {
    at(WED_10AM);
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    expect(await raise(t, w.sessionId)).toBe("posted");
    const [alert] = await comeOverAlerts(t);
    expect(alert.dedupKey).toBe(comeOverDedupKey(w.sessionId));
    expect((await slackPosts(t)).map((p) => p.channelId)).toEqual(["C_HOME"]);
  });

  test("school hours are judged when the child wrote, not when the read ran", async () => {
    // Asked for help at 2:56 pm; the read got to it at 3:01 pm (Chicago, CST).
    const asked = Date.parse("2026-12-09T20:56:00Z");
    at(Date.parse("2026-12-09T21:01:00Z"));
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    expect(await raise(t, w.sessionId, { turnAt: asked })).toBe("posted");
    expect(await slackPosts(t)).toHaveLength(1);
  });

  test("a 7:58 request read at 8:03 posts", async () => {
    at(Date.parse("2026-12-09T14:03:00Z"));
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    expect(await raise(t, w.sessionId, { turnAt: Date.parse("2026-12-09T13:58:00Z") })).toBe("posted");
  });

  test("a daytime turn first quoted by a read hours later is recorded", async () => {
    at(Date.parse("2026-12-09T20:00:00Z")); // 2 pm, in hours
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    expect(await raise(t, w.sessionId, { turnAt: WED_10AM })).toBe("recorded");
    expect(await slackPosts(t)).toHaveLength(0);
  });

  test("a night turn read at night is recorded", async () => {
    at(WED_7PM + 10 * 60_000);
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    expect(await raise(t, w.sessionId, { turnAt: WED_7PM })).toBe("recorded");
  });

  test("a weeks-old turn on a session that is not archived is recorded, not posted", async () => {
    at(WED_10AM);
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    expect(await raise(t, w.sessionId, { turnAt: WED_10AM - 21 * 24 * 60 * 60_000 })).toBe("recorded");
    expect(await slackPosts(t)).toHaveLength(0);
  });

  test("a turn written after school stays off Slack even when read in the morning", async () => {
    const asked = Date.parse("2026-12-09T01:00:00Z"); // Tuesday 7 pm
    at(WED_10AM);
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    expect(await raise(t, w.sessionId, { turnAt: asked })).toBe("recorded");
    expect(await slackPosts(t)).toHaveLength(0);
  });

  test("a yes in the evening is recorded and not posted", async () => {
    at(WED_7PM);
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    expect(await raise(t, w.sessionId)).toBe("recorded");
    const rows = await comeOverAlerts(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "come_over",
      scholarId: w.scholarId,
      sessionId: w.sessionId,
      dedupKey: comeOverOffHoursDedupKey(w.sessionId),
      title: "Ana Reyes may need you in “Watch a Bird Feeder”",
    });
    expect(await slackPosts(t)).toHaveLength(0);

    // Later yeses the same evening keep to that one record.
    expect(await raise(t, w.sessionId)).toBe("recorded");
    expect(await comeOverAlerts(t)).toHaveLength(1);
    expect(await slackPosts(t)).toHaveLength(0);
  });

  test("a yes on a weekend is recorded and not posted", async () => {
    at(SAT_10AM);
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    expect(await raise(t, w.sessionId)).toBe("recorded");
    expect(await comeOverAlerts(t)).toHaveLength(1);
    expect(await slackPosts(t)).toHaveLength(0);
  });

  test("a yes on a no-school weekday is recorded and not posted", async () => {
    at(WED_10AM);
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    await t.run((ctx) =>
      ctx.db.insert("schoolClosures", {
        institutionId: w.institutionId,
        startDayKey: "2026-12-09",
        endDayKey: "2026-12-09",
        label: "Staff Development Day",
        kind: "staffOnly",
      }),
    );
    expect(await raise(t, w.sessionId)).toBe("recorded");
    expect(await slackPosts(t)).toHaveLength(0);
  });

  test("a record before the first bell doesn't hold back a page once school starts", async () => {
    at(WED_7_30AM);
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    expect(await raise(t, w.sessionId)).toBe("recorded");
    vi.setSystemTime(WED_10AM);
    expect(await raise(t, w.sessionId)).toBe("posted");
    expect(await comeOverAlerts(t)).toHaveLength(2);
    expect(await slackPosts(t)).toHaveLength(1);
  });

  test("a school with no bell schedule posts at any hour", async () => {
    at(SAT_10AM);
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await t.run((ctx) =>
      ctx.db.patch(w.institutionId, { timeZone: "America/Chicago" }),
    );
    expect(await raise(t, w.sessionId)).toBe("posted");
    expect(await slackPosts(t)).toHaveLength(1);
  });

  test("an off-hours record doesn't silence a stuck note", async () => {
    at(WED_7PM);
    const t = convexTest(schema, modules);
    const w = await scheduledWorld(t);
    const page = await raise(t, w.sessionId);
    expect(page).toBe("recorded");

    // The observer's wiring (observer.ts §6.7): a stuck note on the same
    // pass goes quiet only when the come-over page covered it.
    await t.mutation(internal.alerts.raise, {
      kind: "chat_stuck",
      severity: "warning",
      title: "Going in circles — Ana Reyes",
      body: "Going in circles on the tally.",
      source: "observer",
      audience: "institution",
      scholarId: w.scholarId,
      sessionId: w.sessionId,
      dedupKey: `chat_stuck:${w.scholarId}:${w.sessionId}`,
      ...(comeOverSilencesChatAlerts(page) ? { postToSlack: false } : {}),
    });
    const posts = await slackPosts(t);
    expect(posts).toHaveLength(1);
    expect(posts[0].text).toContain("Going in circles — Ana Reyes");
  });
});
