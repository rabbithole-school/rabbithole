import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import schema from "../schema";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";

// The week's screen time is tens of thousands of heartbeat rows. A read that
// fails (or runs past Convex's limits) must cost the roundup, never the
// day's builds post.
vi.mock("../deviceActivity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../deviceActivity")>()),
  readScholarDayUsage: vi.fn(async () => {
    throw new Error("Too many documents read in a single function execution");
  }),
}));

// The builds read can fail too. While `failBuildsRead` is set, the step that
// links each build to its session throws, the way a read past Convex's limits
// would.
const builds = vi.hoisted(() => ({ failBuildsRead: false }));
vi.mock("../lib/channels", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/channels")>();
  return {
    ...real,
    sessionPath: (sessionId: string, scholarId?: string) => {
      if (builds.failBuildsRead) {
        throw new Error("Too many documents read in a single function execution");
      }
      return real.sessionPath(sessionId, scholarId);
    },
  };
});

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

// Fri 2026-11-06, 2:05 PM HST.
const FRIDAY = Date.parse("2026-11-07T00:05:00.000Z");
const previousSlackToken = process.env.SLACK_BOT_TOKEN;
const realFetch = globalThis.fetch;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FRIDAY);
  process.env.SLACK_BOT_TOKEN = "xoxb-test";
});

afterEach(() => {
  builds.failBuildsRead = false;
  vi.useRealTimers();
  globalThis.fetch = realFetch;
  if (previousSlackToken === undefined) delete process.env.SLACK_BOT_TOKEN;
  else process.env.SLACK_BOT_TOKEN = previousSlackToken;
});

async function seedClass(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) => {
    const institutionId = await ctx.db.insert("institutions", {
      name: "Moli School",
      slug: "moli",
      kind: "school",
      isPrimary: true,
      timeZone: "Pacific/Honolulu",
    });
    const teacherId = await ctx.db.insert("users", {
      name: "Fictional Teacher",
      username: "fictional-teacher",
      role: "teacher",
    });
    const scholarId = await ctx.db.insert("users", {
      name: "Kai",
      username: "kai",
      role: "scholar",
      institutionId,
    });
    await ctx.db.insert("scholarGroups", {
      teacherId,
      institutionId,
      name: "Geckos",
      scholarIds: [scholarId],
      slackChannelId: "C123",
    });
    const activityId = await ctx.db.insert("activities", {
      title: "Fraction Lab",
      kind: "offline",
      order: 0,
    });
    await ctx.db.insert("activityCompletions", {
      scholarId,
      activityId,
      completedAt: FRIDAY - 60_000,
    });
    return { scholarId };
  });
}

/** A Workshop build turn from this afternoon, with its screenshot stored. */
async function seedBuild(
  t: ReturnType<typeof convexTest>,
  scholarId: Id<"users">,
) {
  await t.run(async (ctx) => {
    const sessionId = await ctx.db.insert("sessions", {
      userId: scholarId,
      title: "Rocket Builder",
      isArchived: false,
      lastMessageAt: FRIDAY - 10_000,
    });
    const storageId = await ctx.storage.store(
      new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }),
    );
    await ctx.db.insert("messages", {
      sessionId,
      role: "assistant",
      content: "I added the payload bay.",
      flagged: false,
      renderCheck: {
        checkId: "check-1",
        requestedAt: FRIDAY - 10_000,
        answeredAt: FRIDAY - 10_000,
        snapshotStorageId: storageId,
        consoleLines: [],
        stateJson: "{}",
      },
    });
  });
}

function stubSlack() {
  const posts: Array<Record<string, unknown>> = [];
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const method = String(url);
    if (method.includes("conversations.")) return json({ ok: true, messages: [] });
    if (method.includes("files.getUploadURLExternal")) {
      return json({
        ok: true,
        upload_url: "https://files.slack.test/upload/F1",
        file_id: "F1",
      });
    }
    if (method.startsWith("https://files.slack.test/upload/")) {
      return new Response("OK", { status: 200 });
    }
    if (method.includes("files.completeUploadExternal")) return json({ ok: true });
    expect(method).toContain("chat.postMessage");
    posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return json({ ok: true, ts: `${posts.length}00.1` });
  }) as typeof fetch;
  return posts;
}

test("a Friday with no builds posts nothing when screen time can't be read", async () => {
  const t = convexTest(schema, modules);
  await seedClass(t);
  const posts = stubSlack();

  expect(await t.action(internal.eodCheckin.runDaily, {})).toEqual({
    postedChannels: 0,
    skippedChannels: 1,
  });
  expect(posts).toHaveLength(0);
  expect(await t.run((ctx) => ctx.db.query("eodCheckins").collect())).toEqual([]);
});

test("a Friday with builds posts them without the roundup when screen time can't be read", async () => {
  const t = convexTest(schema, modules);
  const { scholarId } = await seedClass(t);
  await seedBuild(t, scholarId);
  const posts = stubSlack();

  expect(await t.action(internal.eodCheckin.runDaily, {})).toEqual({
    postedChannels: 1,
    skippedChannels: 0,
  });
  // The builds post alone.
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ text: "Today's builds (Friday, November 6)" });
  const checkin = await t.run((ctx) => ctx.db.query("eodCheckins").unique());
  expect(checkin).toMatchObject({ lifecycle: "completed", threadTs: "100.1" });
  expect(checkin?.weekScreenTimeText).toBeUndefined();
});

test("a builds read that fails tries again later instead of passing for a day without builds", async () => {
  const t = convexTest(schema, modules);
  const { scholarId } = await seedClass(t);
  await seedBuild(t, scholarId);
  const posts = stubSlack();

  builds.failBuildsRead = true;
  expect(await t.action(internal.eodCheckin.runDaily, {})).toEqual({
    postedChannels: 0,
    skippedChannels: 1,
  });
  expect(posts).toHaveLength(0);
  const waiting = await t.run((ctx) => ctx.db.query("eodCheckins").unique());
  expect(waiting).toMatchObject({ retryAttempts: 1 });
  expect(waiting?.lastError).toContain("Build screenshots could not be read");

  builds.failBuildsRead = false;
  vi.setSystemTime(FRIDAY + 10 * 60_000);
  expect(
    await t.action(internal.eodCheckin.runDaily, { sweepOnly: true }),
  ).toEqual({ postedChannels: 1, skippedChannels: 0 });
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ text: "Today's builds (Friday, November 6)" });
  const checkin = await t.run((ctx) => ctx.db.query("eodCheckins").unique());
  expect(checkin).toMatchObject({ lifecycle: "completed", threadTs: "100.1" });
});
