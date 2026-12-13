import { convexTest } from "convex-test";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import schema from "../schema";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  checkinDayStartMs,
  renderWeekScreenTime,
  withLastWeek,
  type EodWeekScreenTime,
} from "../lib/eodCheckin";
import { TEST_ACCOUNT_IDS } from "../lib/testAccounts";
import { instantForLocalMinutes } from "../../shared/institutionDay";
import type { SlackMessage } from "../lib/slackApi";

// The roundup's charts are drawn in their own scheduled action
// (eodScreenTimeCharts.test.ts covers it). Here it only records that it was
// scheduled, so a test that advances the clock never starts drawing them.
vi.mock("../eodScreenTimeCharts", async () => {
  const { internalAction } = await import("../_generated/server");
  const { v } = await import("convex/values");
  return {
    postCharts: internalAction({
      args: {
        checkinId: v.id("eodCheckins"),
        channelId: v.string(),
        roundupTs: v.string(),
      },
      handler: async () => ({ posted: false, reason: "not drawn here" }),
    }),
  };
});

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const WEEKDAY = Date.parse("2026-07-28T00:05:00.000Z"); // Mon 2:05 PM HST
const SATURDAY = Date.parse("2026-08-02T00:05:00.000Z"); // Sat 2:05 PM HST
const previousSlackToken = process.env.SLACK_BOT_TOKEN;
const previousAnthropicKey = process.env.ANTHROPIC_API_KEY;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(WEEKDAY);
  delete process.env.SLACK_BOT_TOKEN;
  delete process.env.ANTHROPIC_API_KEY;
});

afterEach(() => {
  vi.useRealTimers();
  if (previousSlackToken === undefined) {
    delete process.env.SLACK_BOT_TOKEN;
  } else {
    process.env.SLACK_BOT_TOKEN = previousSlackToken;
  }
  if (previousAnthropicKey === undefined) {
    delete process.env.ANTHROPIC_API_KEY;
  } else {
    process.env.ANTHROPIC_API_KEY = previousAnthropicKey;
  }
});

async function seedLinkedGroup(
  t: ReturnType<typeof convexTest>,
  options: { linked?: boolean; withCompletion?: boolean } = {},
) {
  return await t.run(async (ctx) => {
    const institutionId = await ctx.db.insert("institutions", {
      name: "Moli School",
      slug: "moli",
      kind: "school",
      isPrimary: true,
      timeZone: "Pacific/Honolulu",
    });
    const teacherId = await ctx.db.insert("users", {
      name: "Test Teacher",
      username: "test-teacher",
      role: "teacher",
    });
    const scholarId = await ctx.db.insert("users", {
      name: "Kai",
      username: "kai",
      role: "scholar",
      institutionId,
    });
    const groupId = await ctx.db.insert("scholarGroups", {
      teacherId,
      institutionId,
      name: "Geckos",
      scholarIds: [scholarId],
      ...(options.linked === false ? {} : { slackChannelId: "C123" }),
    });

    let activityId: Id<"activities"> | null = null;
    if (options.withCompletion) {
      activityId = await ctx.db.insert("activities", {
        title: "Fraction Lab",
        kind: "offline",
        order: 0,
      });
      await ctx.db.insert("activityCompletions", {
        scholarId,
        activityId,
        completedAt: Date.now() - 60_000,
      });
    }
    return { institutionId, teacherId, scholarId, groupId, activityId };
  });
}

function stubSlackPosts(
  responses: Array<Record<string, unknown> | Response> = [],
  reads: {
    history?: Array<Record<string, unknown>>;
    replies?: Array<Record<string, unknown>>;
  } = {},
  options: { hangUploads?: boolean } = {},
) {
  const realFetch = globalThis.fetch;
  const posts: Array<Record<string, unknown>> = [];
  const uploads: Array<{
    fileId: string;
    channel: unknown;
    threadTs: unknown;
    title: unknown;
    initialComment: unknown;
    filename: string | null;
  }> = [];
  // Every write, in order: "post" (chat.postMessage) or "upload" (a file),
  // and the (fake) clock when it happened.
  const writes: Array<"post" | "upload"> = [];
  const writeTimes: number[] = [];
  // Uploads run in parallel, so each gets its own id and upload URL.
  let nextFileId = 0;
  const filenameById = new Map<string, string | null>();
  const history = reads.history ?? [];
  const replies = reads.replies ?? [];
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  globalThis.fetch = (async (
    url: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const method = String(url);
    if (method.includes("conversations.history")) {
      return json(history.shift() ?? { ok: true, messages: [] });
    }
    if (method.includes("conversations.replies")) {
      return json(replies.shift() ?? { ok: true, messages: [] });
    }
    if (method.includes("files.getUploadURLExternal")) {
      nextFileId += 1;
      return json({
        ok: true,
        upload_url: `https://files.slack.test/upload/F${nextFileId}`,
        file_id: `F${nextFileId}`,
      });
    }
    if (method.startsWith("https://files.slack.test/upload/")) {
      if (options.hangUploads) return new Promise<Response>(() => {});
      filenameById.set(
        method.slice(method.lastIndexOf("/") + 1),
        ((init?.body as FormData).get("file") as File).name ?? null,
      );
      return new Response("OK", { status: 200 });
    }
    if (method.includes("files.completeUploadExternal")) {
      const body = JSON.parse(String(init?.body)) as {
        channel_id: unknown;
        thread_ts: unknown;
        initial_comment: unknown;
        files: Array<{ id: string; title: unknown }>;
      };
      const fileId = body.files[0]?.id ?? "";
      uploads.push({
        fileId,
        channel: body.channel_id,
        threadTs: body.thread_ts,
        title: body.files[0]?.title,
        initialComment: body.initial_comment,
        filename: filenameById.get(fileId) ?? null,
      });
      writes.push("upload");
      writeTimes.push(Date.now());
      return json({ ok: true });
    }
    expect(method).toContain("chat.postMessage");
    writes.push("post");
    writeTimes.push(Date.now());
    posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const response = responses[posts.length - 1];
    if (response instanceof Response) return response;
    return new Response(
      JSON.stringify(
        response ?? {
          ok: true,
          ts: `${posts.length}00.1`,
        },
      ),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  }) as typeof fetch;
  return {
    posts,
    uploads,
    writes,
    writeTimes,
    history,
    replies,
    restore: () => {
      globalThis.fetch = realFetch;
    },
  };
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * A scholar's build turn the way the Workshop leaves it: an assistant message
 * whose render check was answered with a screenshot. `createdAt` sets the
 * clock for the insert, so a turn can land on an earlier day.
 */
async function seedBuildTurn(
  t: ReturnType<typeof convexTest>,
  sessionId: Id<"sessions">,
  createdAt: number,
): Promise<Id<"_storage">> {
  const restore = Date.now();
  vi.setSystemTime(createdAt);
  try {
    return await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(
        new Blob([PNG_BYTES], { type: "image/png" }),
      );
      await ctx.db.insert("messages", {
        sessionId,
        role: "assistant",
        content: "I added the payload bay.",
        flagged: false,
        renderCheck: {
          checkId: `check-${createdAt}`,
          requestedAt: createdAt,
          answeredAt: createdAt,
          snapshotStorageId: storageId,
          consoleLines: [],
          stateJson: "{}",
        },
      });
      return storageId;
    });
  } finally {
    vi.setSystemTime(restore);
  }
}

// Captured before beforeEach installs the fake clock.
const realSetImmediate = globalThis.setImmediate;
const realDateNow = Date.now;

/** Assistant rows with no app change: play replies and the like. */
async function seedPlainAssistantRows(
  t: ReturnType<typeof convexTest>,
  sessionId: Id<"sessions">,
  count: number,
  createdAt: number,
): Promise<void> {
  const restore = Date.now();
  vi.setSystemTime(createdAt);
  try {
    await t.run(async (ctx) => {
      for (let i = 0; i < count; i += 1) {
        await ctx.db.insert("messages", {
          sessionId,
          role: "assistant",
          content: `Nice move ${i}.`,
          flagged: false,
        });
      }
    });
  } finally {
    vi.setSystemTime(restore);
  }
}

/**
 * Run an action that waits on timers (the builds post waits out Slack's file
 * processing, under a deadline) on this file's fake clock. While a timer is
 * pending the clock moves in small steps with a near-zero real yield between
 * them, so in-process work keeps pace and a deadline fires only when something
 * actually stalls; otherwise it just yields, for real I/O such as a cold
 * module load. No real seconds pass waiting on timers.
 */
async function settleWithFakeTimers<T>(run: Promise<T>): Promise<T> {
  let settled = false;
  void run.then(
    () => (settled = true),
    () => (settled = true),
  );
  const giveUpAt = realDateNow() + 15_000;
  while (!settled && realDateNow() < giveUpAt) {
    if (vi.getTimerCount() > 0) await vi.advanceTimersByTimeAsync(250);
    await new Promise((resolve) => realSetImmediate(resolve));
  }
  return run;
}

async function seedSession(
  t: ReturnType<typeof convexTest>,
  userId: Id<"users">,
  title: string,
  extra: {
    teacherArchivedAt?: number;
    isTestDrive?: boolean;
    institutionId?: Id<"institutions">;
  } = {},
): Promise<Id<"sessions">> {
  return await t.run(async (ctx) =>
    ctx.db.insert("sessions", {
      userId,
      title,
      isArchived: false,
      lastMessageAt: Date.now(),
      ...extra,
    }),
  );
}


describe("end-of-day Slack posts", () => {
  test("a stamped group's stale roster can't show a transferred scholar's build", async () => {
    const t = convexTest(schema, modules);
    const { groupId, scholarId } = await t.run(async (ctx) => {
      const [moli, guests] = await Promise.all([
        ctx.db.insert("institutions", {
          name: "Moli School",
          slug: "moli",
          kind: "school",
        }),
        ctx.db.insert("institutions", {
          name: "Guests",
          slug: "guests",
          kind: "guest",
        }),
      ]);
      const teacherId = await ctx.db.insert("users", {
        role: "teacher",
        username: "teacher",
      });
      const scholarId = await ctx.db.insert("users", {
        role: "scholar",
        username: "moved-scholar",
        name: "Moved Scholar",
        institutionId: guests,
      });
      // A stale pre-transfer membership must lose to users.institutionId.
      await ctx.db.insert("memberships", {
        userId: scholarId,
        role: "scholar",
        institutionId: moli,
      });
      const groupId = await ctx.db.insert("scholarGroups", {
        teacherId,
        institutionId: moli,
        name: "Geckos",
        scholarIds: [scholarId],
        slackChannelId: "C123",
      });
      return { groupId, scholarId };
    });
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      WEEKDAY - 10_000,
    );

    const snapshots = await t.run((ctx) =>
      ctx.runQuery(internal.eodCheckin.collectBuildSnapshots, {
        groupIds: [groupId],
        dayStartMs: checkinDayStartMs(WEEKDAY),
        nowMs: WEEKDAY,
      }),
    );
    expect(snapshots).toEqual([]);
  });

  test("an unstamped legacy group's channel shows no builds", async () => {
    const t = convexTest(schema, modules);
    const { groupId, scholarId } = await t.run(async (ctx) => {
      const institutionId = await ctx.db.insert("institutions", {
        name: "Moli School",
        slug: "moli",
        kind: "school",
      });
      const teacherId = await ctx.db.insert("users", {
        role: "teacher",
        username: "teacher",
      });
      const scholarId = await ctx.db.insert("users", {
        role: "scholar",
        username: "legacy-scholar",
        name: "Legacy Scholar",
        institutionId,
      });
      const groupId = await ctx.db.insert("scholarGroups", {
        teacherId,
        name: "Legacy group",
        scholarIds: [scholarId],
        slackChannelId: "C123",
      });
      return { groupId, scholarId };
    });
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      WEEKDAY - 10_000,
    );

    const snapshots = await t.run((ctx) =>
      ctx.runQuery(internal.eodCheckin.collectBuildSnapshots, {
        groupIds: [groupId],
        dayStartMs: checkinDayStartMs(WEEKDAY),
        nowMs: WEEKDAY,
      }),
    );
    expect(snapshots).toEqual([]);
  });

  test("collects each scholar's newest build screenshot from today", async () => {
    const t = convexTest(schema, modules);
    const { institutionId, scholarId, groupId } = await seedLinkedGroup(t);
    const { noaId, laniId, otherSchoolId } = await t.run(async (ctx) => {
      const noaId = await ctx.db.insert("users", {
        name: "Noa",
        username: "noa",
        role: "scholar",
        institutionId,
      });
      // Same school, not in the Geckos.
      const laniId = await ctx.db.insert("users", {
        name: "Lani",
        username: "lani",
        role: "scholar",
        institutionId,
      });
      await ctx.db.patch(groupId, { scholarIds: [scholarId, noaId] });
      const otherSchoolId = await ctx.db.insert("institutions", {
        name: "Kestrel Academy",
        slug: "kestrel",
        kind: "school",
        timeZone: "Pacific/Honolulu",
      });
      return { noaId, laniId, otherSchoolId };
    });

    const rocket = await seedSession(t, scholarId, "Rocket Builder");
    await seedBuildTurn(t, rocket, WEEKDAY - 120_000);
    const newest = await seedBuildTurn(t, rocket, WEEKDAY - 90_000);
    // Thirty rows of play after the last build: still found.
    await seedPlainAssistantRows(t, rocket, 30, WEEKDAY - 60_000);
    // Newer still, but none of these may reach the channel.
    const hidden = await seedSession(t, scholarId, "Hidden build", {
      teacherArchivedAt: WEEKDAY,
    });
    await seedBuildTurn(t, hidden, WEEKDAY - 5_000);
    const rehearsal = await seedSession(t, scholarId, "A rehearsal", {
      isTestDrive: true,
    });
    await seedBuildTurn(t, rehearsal, WEEKDAY - 4_000);
    const elsewhere = await seedSession(t, scholarId, "Other school's app", {
      institutionId: otherSchoolId,
    });
    await seedBuildTurn(t, elsewhere, WEEKDAY - 3_000);
    // A chat session with no app.
    await seedSession(t, scholarId, "Tide pools");
    // Noa opened an app today, but its only screenshot is from yesterday.
    const garden = await seedSession(t, noaId, "Garden Planner");
    await seedBuildTurn(t, garden, WEEKDAY - 24 * 60 * 60 * 1000);
    // Lani built today but isn't on this channel's roster.
    const lanisApp = await seedSession(t, laniId, "Lani's app");
    await seedBuildTurn(t, lanisApp, WEEKDAY - 2_000);

    const snapshots = await t.run(async (ctx) =>
      ctx.runQuery(internal.eodCheckin.collectBuildSnapshots, {
        groupIds: [groupId],
        dayStartMs: checkinDayStartMs(WEEKDAY, "Pacific/Honolulu"),
        nowMs: WEEKDAY,
      }),
    );
    expect(snapshots).toEqual([
      {
        scholarId,
        sessionId: rocket,
        scholarName: "Kai",
        sessionTitle: "Rocket Builder",
        sessionUrl: expect.stringContaining(String(rocket)),
        storageId: newest,
      },
    ]);
  });

  test("a weekday with no builds posts nothing and leaves no row", async () => {
    const t = convexTest(schema, modules);
    // A completed activity and a queued activity line, but nobody built an app.
    const { groupId } = await seedLinkedGroup(t, { withCompletion: true });
    await t.run((ctx) =>
      ctx.db.insert("slackNotificationQueue", {
        groupId,
        channelId: "C123",
        text: "*Kai* completed *Fraction Lab*",
        sent: false,
      }),
    );
    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("Slack should not be called");
    }) as typeof fetch;
    try {
      expect(await t.action(internal.eodCheckin.runDaily, {})).toEqual({
        postedChannels: 0,
        skippedChannels: 1,
      });
      const state = await t.run(async (ctx) => ({
        checkins: await ctx.db.query("eodCheckins").collect(),
        threads: await ctx.db.query("slackThreads").collect(),
        queued: await ctx.db.query("slackNotificationQueue").collect(),
      }));
      expect(state.checkins).toEqual([]);
      expect(state.threads).toEqual([]);
      // The line stays queued; the hourly flush decides what happens to it.
      expect(state.queued.map((row) => row.sent)).toEqual([false]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("a build day posts the screenshots under the Today's builds header, once", async () => {
    const t = convexTest(schema, modules);
    const { scholarId } = await seedLinkedGroup(t);
    const rocket = await seedSession(t, scholarId, "Rocket Builder");
    await seedBuildTurn(t, rocket, WEEKDAY - 10_000);

    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts();
    try {
      expect(
        await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {})),
      ).toEqual({ postedChannels: 1, skippedChannels: 0 });
      // A private upload, then ONE top-level message.
      expect(slack.writes).toEqual(["upload", "post"]);
      // Slack needs time to process the upload before a block may name it.
      expect(slack.writeTimes[1] - slack.writeTimes[0]).toBeGreaterThanOrEqual(
        2_000,
      );
      expect(slack.uploads).toEqual([
        {
          fileId: "F1",
          channel: undefined,
          threadTs: undefined,
          title: "Rocket Builder",
          initialComment: undefined,
          filename: "rabbithole-build-0.png",
        },
      ]);
      const checkin = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(slack.posts[0]).toMatchObject({
        channel: "C123",
        text: "Today's builds (Monday, July 27)",
        metadata: {
          event_type: "rabbithole_eod_checkin",
          event_payload: { delivery_id: `eod:${checkin!._id}:builds` },
        },
      });
      expect(slack.posts[0].thread_ts).toBeUndefined();
      expect(slack.posts[0].markdown_text).toBeUndefined();
      const blocks = slack.posts[0].blocks as Array<Record<string, unknown>>;
      expect(blocks).toHaveLength(3);
      expect(blocks[0]).toEqual({
        type: "section",
        text: { type: "mrkdwn", text: "*Today's builds* (Monday, July 27)" },
      });
      expect(
        (blocks[1].text as { text: string }).text,
      ).toMatch(/^\*Kai\* · <http[^|>]+\|Rocket Builder>$/);
      expect(blocks[2]).toEqual({
        type: "image",
        slack_file: { id: "F1" },
        alt_text: "Screenshot of Rocket Builder",
      });
      for (const post of slack.posts) {
        expect(JSON.stringify(post)).not.toMatch(
          /Daily Reader|Questions for you|wrap-up/i,
        );
      }

      // The builds post is the day's thread; nothing registers it with the
      // aide any more.
      expect(checkin).toMatchObject({
        lifecycle: "completed",
        threadTs: "100.1",
      });
      expect(checkin?.parentText).toBeUndefined();
      expect(checkin?.replyText).toBeUndefined();
      expect(
        await t.run((ctx) => ctx.db.query("slackThreads").collect()),
      ).toEqual([]);

      // A second run the same day posts nothing.
      expect(
        await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {})),
      ).toEqual({ postedChannels: 0, skippedChannels: 1 });
      expect(slack.writes).toEqual(["upload", "post"]);
    } finally {
      slack.restore();
    }
  });

  test("waits out Slack's file processing before posting the builds", async () => {
    const t = convexTest(schema, modules);
    const { scholarId } = await seedLinkedGroup(t);
    const rocket = await seedSession(t, scholarId, "Rocket Builder");
    await seedBuildTurn(t, rocket, WEEKDAY - 10_000);

    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts([
      { ok: false, error: "invalid_blocks" },
      { ok: true, ts: "100.2" },
    ]);
    try {
      expect(
        await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {})),
      ).toEqual({ postedChannels: 1, skippedChannels: 0 });
      expect(slack.writes).toEqual(["upload", "post", "post"]);
      expect(slack.writeTimes[1] - slack.writeTimes[0]).toBeGreaterThanOrEqual(
        2_000,
      );
      expect(slack.writeTimes[2] - slack.writeTimes[1]).toBeGreaterThanOrEqual(
        2_000,
      );
      expect(slack.posts[1]).toMatchObject({
        text: "Today's builds (Monday, July 27)",
      });
      const checkin = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(checkin).toMatchObject({ lifecycle: "completed", threadTs: "100.2" });
    } finally {
      slack.restore();
    }
  });

  test("a screenshot that's gone is left out and the rest still post", async () => {
    const t = convexTest(schema, modules);
    const { institutionId, scholarId, groupId } = await seedLinkedGroup(t);
    const noaId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("users", {
        name: "Noa",
        username: "noa",
        role: "scholar",
        institutionId,
      });
      await ctx.db.patch(groupId, { scholarIds: [scholarId, id] });
      return id;
    });
    await seedBuildTurn(t, await seedSession(t, scholarId, "Rocket Builder"), WEEKDAY - 10_000);
    const gone = await seedBuildTurn(
      t,
      await seedSession(t, noaId, "Garden Planner"),
      WEEKDAY - 9_000,
    );
    // Noa's screenshot is gone by the time it would upload. (Choosing never
    // reads the blob, so it is still chosen.)
    await t.run(async (ctx) => ctx.storage.delete(gone));
    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts();
    try {
      expect(
        await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {})),
      ).toEqual({ postedChannels: 1, skippedChannels: 0 });
      // One upload (Kai's), then the builds post.
      expect(slack.writes).toEqual(["upload", "post"]);
      const checkin = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(checkin?.buildSnapshots).toHaveLength(2);
      const blocks = slack.posts[0].blocks as Array<{ type: string }>;
      expect(blocks.map((block) => block.type)).toEqual([
        "section",
        "section",
        "image",
      ]);
    } finally {
      slack.restore();
    }
  });

  test("two builds upload side by side and each keeps its own caption", async () => {
    const t = convexTest(schema, modules);
    const { institutionId, scholarId, groupId } = await seedLinkedGroup(t);
    const noaId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("users", {
        name: "Noa",
        username: "noa",
        role: "scholar",
        institutionId,
      });
      await ctx.db.patch(groupId, { scholarIds: [scholarId, id] });
      return id;
    });
    await seedBuildTurn(t, await seedSession(t, scholarId, "Rocket Builder"), WEEKDAY - 10_000);
    await seedBuildTurn(t, await seedSession(t, noaId, "Garden Planner"), WEEKDAY - 9_000);
    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts();
    try {
      expect(
        await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {})),
      ).toEqual({ postedChannels: 1, skippedChannels: 0 });
      expect(slack.writes).toEqual(["upload", "upload", "post"]);
      const titleByFile = new Map(
        slack.uploads.map((upload) => [upload.fileId, upload.title]),
      );
      expect(new Set(titleByFile.keys()).size).toBe(2);
      const blocks = slack.posts[0].blocks as Array<{
        type: string;
        text?: { text: string };
        slack_file?: { id: string };
      }>;
      const pairs = [1, 3].map((i) => ({
        caption: blocks[i].text!.text,
        title: titleByFile.get(blocks[i + 1].slack_file!.id),
      }));
      expect(pairs).toEqual([
        { caption: expect.stringMatching(/^\*Kai\* · <[^|]+\|Rocket Builder>$/), title: "Rocket Builder" },
        { caption: expect.stringMatching(/^\*Noa\* · <[^|]+\|Garden Planner>$/), title: "Garden Planner" },
      ]);
    } finally {
      slack.restore();
    }
  });

  test("a stalled upload gives up after 45 seconds and retries later", async () => {
    const t = convexTest(schema, modules);
    const { scholarId } = await seedLinkedGroup(t);
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      WEEKDAY - 10_000,
    );
    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts([], {}, { hangUploads: true });
    try {
      expect(
        await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {})),
      ).toEqual({ postedChannels: 0, skippedChannels: 1 });
      expect(slack.writes).toEqual([]);
      expect(Date.now() - WEEKDAY).toBeGreaterThanOrEqual(45_000);
      const checkin = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(checkin).toMatchObject({
        lifecycle: "reply_pending",
        retryAttempts: 1,
        lastError: "Builds post ran out of time",
      });
      expect(checkin?.buildSnapshots).toHaveLength(1);
    } finally {
      slack.restore();
    }
  });

  test("a retry drops the picture of a scholar who left the group", async () => {
    const t = convexTest(schema, modules);
    const { groupId, scholarId } = await seedLinkedGroup(t);
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      WEEKDAY - 10_000,
    );
    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts([{ ok: false, error: "not_in_channel" }]);
    try {
      expect(
        await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {})),
      ).toEqual({ postedChannels: 0, skippedChannels: 1 });
      const pending = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(pending).toMatchObject({
        lifecycle: "reply_pending",
        retryAttempts: 1,
      });
      expect(pending?.buildSnapshots).toHaveLength(1);

      await t.run(async (ctx) => ctx.db.patch(groupId, { scholarIds: [] }));
      vi.setSystemTime(WEEKDAY + 2 * 60 * 60 * 1000 + 60_000);
      expect(
        await settleWithFakeTimers(
          t.action(internal.eodCheckin.runDaily, { sweepOnly: true }),
        ),
      ).toEqual({ postedChannels: 0, skippedChannels: 1 });
      // Only the first attempt reached Slack; the retry had nothing to show.
      expect(slack.writes).toEqual(["upload", "post"]);
      const cancelled = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(cancelled).toMatchObject({ lifecycle: "failed" });
    } finally {
      slack.restore();
    }
  });

  test("reconciles an ambiguously accepted builds post instead of posting it twice", async () => {
    const t = convexTest(schema, modules);
    const { scholarId } = await seedLinkedGroup(t);
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      WEEKDAY - 10_000,
    );
    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts([{ ok: false, error: "fatal_error" }]);
    try {
      expect(
        await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {})),
      ).toEqual({ postedChannels: 0, skippedChannels: 1 });
      expect(slack.posts).toHaveLength(1);
      const pending = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(pending).toMatchObject({
        lifecycle: "reply_pending",
        retryAttempts: 1,
      });
      // Slack did accept it, on the second page of history.
      slack.history.push({
        ok: true,
        messages: [],
        response_metadata: { next_cursor: "next-page" },
      });
      slack.history.push({
        ok: true,
        messages: [
          {
            ts: "100.1",
            metadata: {
              event_type: "rabbithole_eod_checkin",
              event_payload: { delivery_id: `eod:${pending!._id}:builds` },
            },
          } satisfies Partial<SlackMessage>,
        ],
      });

      // Past the five-minute backoff, which counts from the failed post.
      vi.setSystemTime(WEEKDAY + 10 * 60_000);
      expect(
        await settleWithFakeTimers(
          t.action(internal.eodCheckin.runDaily, { sweepOnly: true }),
        ),
      ).toEqual({ postedChannels: 1, skippedChannels: 0 });
      expect(slack.posts).toHaveLength(1);
      expect(slack.uploads).toHaveLength(1);
      const checkin = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(checkin).toMatchObject({ lifecycle: "completed", threadTs: "100.1" });
    } finally {
      slack.restore();
    }
  });

  test("retains Slack Retry-After before sweeping a rate-limited builds post", async () => {
    const t = convexTest(schema, modules);
    const { scholarId } = await seedLinkedGroup(t);
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      WEEKDAY - 10_000,
    );
    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts([
      new Response(JSON.stringify({ ok: false, error: "ratelimited" }), {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          // Longer than the five-minute backoff, so it is what decides.
          "Retry-After": "600",
        },
      }),
    ]);
    try {
      expect(
        await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {})),
      ).toEqual({ postedChannels: 0, skippedChannels: 1 });
      const checkin = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(checkin?.retryAt).toBeGreaterThanOrEqual(WEEKDAY + 600_000);

      vi.setSystemTime(WEEKDAY + 590_000);
      expect(
        await t.action(internal.eodCheckin.runDaily, { sweepOnly: true }),
      ).toEqual({ postedChannels: 0, skippedChannels: 0 });
      expect(slack.posts).toHaveLength(1);
    } finally {
      slack.restore();
    }
  });

  test("cancels a row the retired summary had prepared, without posting", async () => {
    const t = convexTest(schema, modules);
    const { groupId } = await seedLinkedGroup(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("eodCheckins", {
        channelId: "C123",
        dateKey: "2026-07-27",
        groupIds: [groupId],
        threadTs: "100.1",
        lifecycle: "reply_pending",
        replyText: "An old wrap-up",
        retryAt: WEEKDAY,
        postedAt: WEEKDAY - 2 * 60 * 60 * 1000,
      });
      await ctx.db.insert("eodCheckins", {
        channelId: "C123",
        dateKey: "2026-07-24",
        groupIds: [groupId],
        threadTs: "90.1",
        lifecycle: "parent_staged",
        retryAt: WEEKDAY,
        postedAt: WEEKDAY - 3 * 24 * 60 * 60 * 1000,
      });
    });
    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("Slack should not be called");
    }) as typeof fetch;
    try {
      expect(
        await t.action(internal.eodCheckin.runDaily, { sweepOnly: true }),
      ).toEqual({ postedChannels: 0, skippedChannels: 2 });
      const rows = await t.run((ctx) => ctx.db.query("eodCheckins").collect());
      expect(rows.map((row) => row.lifecycle)).toEqual(["failed", "failed"]);
      expect(rows.every((row) => row.retryAt === undefined)).toBe(true);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("sweeps a due retry after completed rows have filled the retry index", async () => {
    const t = convexTest(schema, modules);
    const { groupId } = await seedLinkedGroup(t);
    const dueId = await t.run(async (ctx) => {
      for (let index = 0; index <= 20; index += 1) {
        await ctx.db.insert("eodCheckins", {
          channelId: `Cdone${index}`,
          dateKey: "2026-07-27",
          groupIds: [groupId],
          lifecycle: "completed",
          postedAt: WEEKDAY,
        });
      }
      return await ctx.db.insert("eodCheckins", {
        channelId: "C123",
        dateKey: "2026-07-27",
        groupIds: [groupId],
        lifecycle: "reply_pending",
        retryAt: WEEKDAY - 1,
        postedAt: WEEKDAY,
      });
    });

    const due = await t.mutation(internal.eodCheckin.claimDueRetries, {});
    expect(due.map((checkin) => checkin._id)).toEqual([dueId]);
  });

  test("persists a day's institution for a later retry", async () => {
    const t = convexTest(schema, modules);
    const { groupId } = await seedLinkedGroup(t);
    const institutionId = await t.run(async (ctx) =>
      ctx.db.insert("institutions", {
        name: "Harbor School",
        slug: "harbor",
        kind: "school",
      }),
    );
    const claim = await t.mutation(internal.eodCheckin.claimCheckin, {
      channelId: "C123",
      dateKey: "2026-07-27",
      groupIds: [groupId],
      dayStartMs: WEEKDAY,
      dateLabel: "Monday, July 27",
      institutionId,
    });
    const checkin = await t.run(async (ctx) =>
      ctx.db.get(claim.checkinId!),
    );
    expect(checkin?.institutionId).toBe(institutionId);
  });

  test("reclaims and finalizes an unfinalized claim after two hours", async () => {
    const t = convexTest(schema, modules);
    const { groupId } = await seedLinkedGroup(t);
    const claimArgs = {
      channelId: "C123",
      dateKey: "2026-07-27",
      groupIds: [groupId],
    };

    const first = await t.mutation(internal.eodCheckin.claimCheckin, claimArgs);
    expect(first.claimed).toBe(true);
    expect(first.checkinId).toBeDefined();

    const reclaimedAt = WEEKDAY + 2 * 60 * 60 * 1000 + 60_000;
    vi.setSystemTime(reclaimedAt);
    const reclaimed = await t.mutation(
      internal.eodCheckin.claimCheckin,
      claimArgs,
    );
    expect(reclaimed).toEqual(first);

    await t.mutation(internal.eodCheckin.finalizeCheckin, {
      checkinId: reclaimed.checkinId!,
      threadTs: "200.1",
    });
    const checkins = await t.run(async (ctx) =>
      ctx.db.query("eodCheckins").collect(),
    );
    expect(checkins).toHaveLength(1);
    expect(checkins[0]).toMatchObject({
      postedAt: reclaimedAt,
      threadTs: "200.1",
      lifecycle: "completed",
    });
  });

  test("treats a lifecycle-less legacy thread as finalized", async () => {
    const t = convexTest(schema, modules);
    const { groupId } = await seedLinkedGroup(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("eodCheckins", {
        channelId: "C123",
        dateKey: "2026-07-27",
        groupIds: [groupId],
        threadTs: "100.1",
        postedAt: WEEKDAY - 3 * 60 * 60 * 1000,
      });
    });
    expect(
      await t.mutation(internal.eodCheckin.claimCheckin, {
        channelId: "C123",
        dateKey: "2026-07-27",
        groupIds: [groupId],
      }),
    ).toEqual({ claimed: false });
  });

  test("does not reclaim a fresh unfinalized claim", async () => {
    const t = convexTest(schema, modules);
    const { groupId } = await seedLinkedGroup(t);
    const claimArgs = {
      channelId: "C123",
      dateKey: "2026-07-27",
      groupIds: [groupId],
    };

    const first = await t.mutation(internal.eodCheckin.claimCheckin, claimArgs);
    vi.setSystemTime(WEEKDAY + 119 * 60_000);
    expect(
      await t.mutation(internal.eodCheckin.claimCheckin, claimArgs),
    ).toEqual({ claimed: false });

    const checkins = await t.run(async (ctx) =>
      ctx.db.query("eodCheckins").collect(),
    );
    expect(checkins).toHaveLength(1);
    expect(checkins[0].postedAt).toBe(WEEKDAY);
    expect(checkins[0]._id).toBe(first.checkinId);
  });

  test("never reclaims a finalized day", async () => {
    const t = convexTest(schema, modules);
    const { groupId } = await seedLinkedGroup(t);
    const claimArgs = {
      channelId: "C123",
      dateKey: "2026-07-27",
      groupIds: [groupId],
    };

    const first = await t.mutation(internal.eodCheckin.claimCheckin, claimArgs);
    expect(first.checkinId).toBeDefined();
    await t.mutation(internal.eodCheckin.finalizeCheckin, {
      checkinId: first.checkinId!,
      threadTs: "300.1",
    });

    vi.setSystemTime(WEEKDAY + 2 * 60 * 60 * 1000 + 60_000);
    expect(
      await t.mutation(internal.eodCheckin.claimCheckin, claimArgs),
    ).toEqual({ claimed: false });
    const checkins = await t.run(async (ctx) =>
      ctx.db.query("eodCheckins").collect(),
    );
    expect(checkins).toHaveLength(1);
    expect(checkins[0]).toMatchObject({
      postedAt: WEEKDAY,
      threadTs: "300.1",
    });
  });

  test("skips weekends without claiming a day", async () => {
    vi.setSystemTime(SATURDAY);
    const t = convexTest(schema, modules);
    const { scholarId } = await seedLinkedGroup(t);
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      SATURDAY - 10_000,
    );
    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("Slack should not be called");
    }) as typeof fetch;
    try {
      expect(await t.action(internal.eodCheckin.runDaily, {})).toEqual({
        postedChannels: 0,
        skippedChannels: 0,
      });
      const checkins = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").collect(),
      );
      expect(checkins).toHaveLength(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("does nothing when no groups have linked channels", async () => {
    const t = convexTest(schema, modules);
    const { scholarId } = await seedLinkedGroup(t, { linked: false });
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      WEEKDAY - 10_000,
    );
    process.env.SLACK_BOT_TOKEN = "xoxb-test";

    expect(await t.action(internal.eodCheckin.runDaily, {})).toEqual({
      postedChannels: 0,
      skippedChannels: 0,
    });
    const checkins = await t.run(async (ctx) =>
      ctx.db.query("eodCheckins").collect(),
    );
    expect(checkins).toHaveLength(0);
  });

  test("does nothing without a Slack bot token", async () => {
    const t = convexTest(schema, modules);
    const { scholarId } = await seedLinkedGroup(t);
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      WEEKDAY - 10_000,
    );
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("Slack should not be called");
    }) as typeof fetch;
    try {
      expect(await t.action(internal.eodCheckin.runDaily, {})).toEqual({
        postedChannels: 0,
        skippedChannels: 0,
      });
      const checkins = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").collect(),
      );
      expect(checkins).toHaveLength(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("the Friday screen-time roundup (TRA-589)", () => {
  // Fri 2026-11-06, midnight HST; the week is Sat Oct 31 through that Friday.
  const FRIDAY_START = Date.parse("2026-11-06T10:00:00.000Z");
  const THURSDAY_START = Date.parse("2026-11-05T10:00:00.000Z");
  const HST = "Pacific/Honolulu";

  /** Foreground at `from`, a heartbeat each minute, background at `to` (HST minutes). */
  async function foreground(
    t: ReturnType<typeof convexTest>,
    userId: Id<"users">,
    institutionId: Id<"institutions">,
    dayKey: string,
    from: number,
    to: number,
  ) {
    await t.run(async (ctx) => {
      for (let minute = from; minute <= to; minute += 1) {
        const clientAt = instantForLocalMinutes(dayKey, minute, HST);
        await ctx.db.insert("deviceActivityEvents", {
          userId,
          institutionId,
          deviceId: "fixture-ipad",
          kind:
            minute === from
              ? "app_foreground"
              : minute === to
                ? "app_background"
                : "heartbeat",
          clientAt,
          receivedAt: clientAt,
          dayKey,
          context: "unknown",
        });
      }
    });
  }

  async function setUpClass(t: ReturnType<typeof convexTest>) {
    return await t.run(async (ctx) => {
      const institutionId = await ctx.db.insert("institutions", {
        name: "Kestrel Academy",
        slug: "kestrel",
        kind: "school",
        timeZone: HST,
      });
      const teacherId = await ctx.db.insert("users", {
        name: "Fictional Teacher",
        username: "fictional-teacher",
        role: "teacher",
      });
      const avaId = await ctx.db.insert("users", {
        name: "Ava Fictional",
        username: "ava-fictional",
        role: "scholar",
        institutionId,
      });
      const benId = await ctx.db.insert("users", {
        name: "Ben Fictional",
        username: "ben-fictional",
        role: "scholar",
        institutionId,
      });
      const groupId = await ctx.db.insert("scholarGroups", {
        teacherId,
        institutionId,
        name: "Fireflies",
        scholarIds: [benId, avaId],
        slackChannelId: "CFICTIONAL",
      });
      return { institutionId, avaId, benId, groupId };
    });
  }

  /** The two week reads the check-in makes on a Friday, merged as it merges them. */
  async function collectFriday(
    t: ReturnType<typeof convexTest>,
    groupId: Id<"scholarGroups">,
  ) {
    const read = (weeksBack: 0 | 1) =>
      t.query(internal.eodCheckin.collectWeekScreenTime, {
        groupIds: [groupId],
        dayStartMs: FRIDAY_START,
        weeksBack,
      });
    const thisWeek = await read(0);
    return { weekScreenTime: thisWeek ? withLastWeek(thisWeek, await read(1)) : null };
  }

  test("on a Friday, each scholar's week splits into school and outside school", async () => {
    const t = convexTest(schema, modules);
    const { institutionId, avaId, groupId } = await setUpClass(t);
    // Tuesday evening: 60 minutes outside school. Friday morning: 30 in school.
    await foreground(t, avaId, institutionId, "2026-11-03", 18 * 60, 19 * 60);
    await foreground(t, avaId, institutionId, "2026-11-06", 9 * 60, 9 * 60 + 30);
    // The Friday before the window does not count.
    await foreground(t, avaId, institutionId, "2026-10-30", 18 * 60, 19 * 60);

    const week = (await collectFriday(t, groupId)).weekScreenTime;
    expect(week).toMatchObject({
      startDayKey: "2026-10-31",
      endDayKey: "2026-11-06",
      schoolDays: 5,
    });
    expect(week?.scholars.map((scholar) => scholar.name)).toEqual([
      "Ava Fictional",
      "Ben Fictional",
    ]);
    expect(week?.scholars[0]).toMatchObject({
      inSchoolMinutes: 30,
      outsideSchoolMinutes: 60,
      buildingMinutes: 0,
      playingMinutes: 0,
    });
    expect(week?.scholars[0].url).toContain(
      `/school/screen-time?scholar=${avaId}&end=2026-11-06`,
    );
    expect(week?.scholars[1]).toMatchObject({
      inSchoolMinutes: 0,
      outsideSchoolMinutes: 0,
    });
  });

  test("last week's time rides along for the comparison", async () => {
    const t = convexTest(schema, modules);
    const { institutionId, avaId, groupId } = await setUpClass(t);
    // This week: Tuesday evening. Last week: Thursday evening and morning.
    await foreground(t, avaId, institutionId, "2026-11-03", 18 * 60, 19 * 60);
    await foreground(t, avaId, institutionId, "2026-10-29", 18 * 60, 18 * 60 + 30);
    await foreground(t, avaId, institutionId, "2026-10-29", 9 * 60, 9 * 60 + 20);

    const week = (await collectFriday(t, groupId)).weekScreenTime;
    expect(week?.lastWeekSchoolDays).toBe(5);
    expect(week?.scholars[0]).toMatchObject({
      name: "Ava Fictional",
      outsideSchoolMinutes: 60,
      lastWeek: { inSchoolMinutes: 20, outsideSchoolMinutes: 30 },
    });
    // Ben had no BunnyPad time last week.
    expect(week?.scholars[1].lastWeek).toBeUndefined();
  });

  test("a closed weekday is not a school day", async () => {
    const t = convexTest(schema, modules);
    const { institutionId, groupId } = await setUpClass(t);
    await t.run((ctx) =>
      ctx.db.insert("schoolClosures", {
        institutionId,
        startDayKey: "2026-11-02",
        endDayKey: "2026-11-03",
        label: "Fictional Break",
        kind: "holiday",
      }),
    );
    expect((await collectFriday(t, groupId)).weekScreenTime?.schoolDays).toBe(3);
  });

  test("a test account is left out of the roundup", async () => {
    const t = convexTest(schema, modules);
    const { institutionId, benId, groupId } = await setUpClass(t);
    await foreground(t, benId, institutionId, "2026-11-03", 18 * 60, 23 * 60);
    // convex-test can't seed a fixed id, so mark this run's account as a test.
    const testAccounts = TEST_ACCOUNT_IDS as Set<string>;
    testAccounts.add(benId);
    try {
      const week = (await collectFriday(t, groupId)).weekScreenTime;
      expect(week?.scholars.map((scholar) => scholar.name)).toEqual([
        "Ava Fictional",
      ]);
    } finally {
      testAccounts.delete(benId);
    }
  });

  test.each([
    { classIsPrimary: true, builderMinutes: 30 },
    { classIsPrimary: false, builderMinutes: 0 },
  ])(
    "an unstamped app play counts only for the primary school's class (TRA-637, primary=$classIsPrimary)",
    async ({ classIsPrimary, builderMinutes }) => {
      const t = convexTest(schema, modules);
      const { institutionId, avaId, groupId } = await setUpClass(t);
      await t.run(async (ctx) => {
        if (classIsPrimary) {
          await ctx.db.patch(institutionId, { isPrimary: true });
        } else {
          // Ava transferred here from the primary school.
          await ctx.db.insert("institutions", {
            name: "Osprey School",
            slug: "osprey",
            kind: "school",
            timeZone: HST,
            isPrimary: true,
          });
        }
        // A legacy, unstamped builder session and its app play, Friday 09:00 to 09:30.
        const sessionId = await ctx.db.insert("sessions", {
          userId: avaId,
          title: "Legacy builder",
          isArchived: false,
        });
        const artifactId = await ctx.db.insert("artifacts", {
          sessionId,
          title: "Legacy",
          content: "<canvas></canvas>",
          lastEditedBy: "ai",
          type: "code",
          language: "html",
        });
        await ctx.db.insert("appPlaySessions", {
          userId: avaId,
          sessionId,
          artifactId,
          surface: "native",
          startedAt: instantForLocalMinutes("2026-11-06", 9 * 60, HST),
          lastActiveAt: instantForLocalMinutes("2026-11-06", 9 * 60 + 30, HST),
          endedAt: instantForLocalMinutes("2026-11-06", 9 * 60 + 30, HST),
          resumes: 0,
        });
      });
      await foreground(t, avaId, institutionId, "2026-11-06", 9 * 60, 9 * 60 + 30);

      const ava = (await collectFriday(t, groupId)).weekScreenTime?.scholars[0];
      expect(ava).toMatchObject({ name: "Ava Fictional", inSchoolMinutes: 30 });
      // No turns of her own, so all of it is playing.
      expect(ava?.buildingMinutes).toBe(0);
      expect(ava?.playingMinutes).toBe(builderMinutes);
    },
  );


  test("the roundup leaves out a guest, a visitor and a withdrawn scholar", async () => {
    const t = convexTest(schema, modules);
    const { institutionId, avaId, groupId } = await setUpClass(t);
    const others = await t.run(async (ctx) => {
      const caraId = await ctx.db.insert("users", {
        name: "Cara Fictional",
        username: "cara-fictional",
        role: "scholar",
        institutionId,
        withdrawnOn: "2026-11-02",
      });
      const deeId = await ctx.db.insert("users", {
        name: "Dee Fictional",
        username: "dee-fictional",
        role: "scholar",
        institutionId,
        enrollmentStanding: "program_guest",
      });
      // A child on a discovery visit sits in the class for the day.
      const eliId = await ctx.db.insert("users", {
        name: "Eli Fictional",
        username: "eli-fictional",
        role: "scholar",
        institutionId,
        enrollmentStanding: "visitor",
      });
      const group = await ctx.db.get(groupId);
      await ctx.db.patch(groupId, {
        scholarIds: [...group!.scholarIds, caraId, deeId, eliId],
      });
      return [caraId, deeId, eliId];
    });
    for (const scholarId of [avaId, ...others]) {
      await foreground(t, scholarId, institutionId, "2026-11-03", 18 * 60, 19 * 60);
    }
    const week = (await collectFriday(t, groupId)).weekScreenTime;
    expect(week?.scholars.map((row) => row.name)).toEqual([
      "Ava Fictional",
      "Ben Fictional",
    ]);
  });

  test("on any other day there is no roundup", async () => {
    const t = convexTest(schema, modules);
    const { institutionId, avaId, groupId } = await setUpClass(t);
    await foreground(t, avaId, institutionId, "2026-11-03", 18 * 60, 19 * 60);
    expect(
      await t.query(internal.eodCheckin.collectWeekScreenTime, {
        groupIds: [groupId],
        dayStartMs: THURSDAY_START,
        weeksBack: 0,
      }),
    ).toBeNull();
  });

  function scholar(
    name: string,
    minutes: Partial<EodWeekScreenTime["scholars"][number]> = {},
  ): EodWeekScreenTime["scholars"][number] {
    return {
      scholarId: name.split(" ")[0].toLowerCase(),
      name,
      url: `https://example.test/${name.split(" ")[0].toLowerCase()}`,
      inSchoolMinutes: 0,
      outsideSchoolMinutes: 0,
      buildingMinutes: 0,
      playingMinutes: 0,
      ...minutes,
    };
  }

  function week(scholars: EodWeekScreenTime["scholars"], schoolDays = 5): EodWeekScreenTime {
    return { startDayKey: "2026-10-31", endDayKey: "2026-11-06", schoolDays, scholars };
  }

  test("lists every scholar who used a BunnyPad by name, then the class median", () => {
    expect(
      renderWeekScreenTime(
        week([
          scholar("Cy Fictional", { inSchoolMinutes: 900, outsideSchoolMinutes: 420 }),
          scholar("Ava Fictional", {
            inSchoolMinutes: 1200,
            outsideSchoolMinutes: 140,
            buildingMinutes: 300,
            playingMinutes: 150,
          }),
          scholar("Ben Fictional", { inSchoolMinutes: 300, outsideSchoolMinutes: 630 }),
          // No BunnyPad at all: not listed, not in the median.
          scholar("Dee Fictional"),
        ]),
      ),
    ).toBe(
      [
        "**Screen time this week** (Sat Oct 31 – Fri Nov 6)",
        "• <https://example.test/ava|Ava Fictional>: 4h a school day at school; 20m a day outside school. Apps they made: 5h building, 2h 30m playing.",
        "• <https://example.test/ben|Ben Fictional>: 1h a school day at school; 1h 30m a day outside school.",
        "• <https://example.test/cy|Cy Fictional>: 3h a school day at school; 1h a day outside school.",
        "Class median: 3h a school day at school, 1h a day outside school.",
      ].join("\n"),
    );
  });

  test("never flags or ranks anyone", () => {
    const text = renderWeekScreenTime(
      week([
        scholar("Ava Fictional", { inSchoolMinutes: 3000, outsideSchoolMinutes: 3000 }),
        scholar("Ben Fictional", { inSchoolMinutes: 10 }),
      ]),
    );
    expect(text).not.toMatch(/guideline|over |too much|\bhigh\b|#\d/i);
  });

  test("a week with no school days reports outside school only", () => {
    expect(
      renderWeekScreenTime(
        week([scholar("Ava Fictional", { inSchoolMinutes: 30, outsideSchoolMinutes: 600 })], 0),
      ),
    ).toBe(
      [
        "**Screen time this week** (Sat Oct 31 – Fri Nov 6)",
        "• <https://example.test/ava|Ava Fictional>: 1h 26m a day outside school.",
        "Class median: 1h 26m a day outside school.",
      ].join("\n"),
    );
  });

  test("each scholar's averages compare against last week", () => {
    const text = renderWeekScreenTime({
      ...week([
        scholar("Ava Fictional", {
          // 4h a school day, last week 3h 20m over four school days.
          inSchoolMinutes: 1200,
          outsideSchoolMinutes: 70,
          lastWeek: { inSchoolMinutes: 800, outsideSchoolMinutes: 70 },
        }),
        scholar("Ben Fictional", {
          // 1h 30m a day outside, last week 2h a day.
          outsideSchoolMinutes: 630,
          lastWeek: { inSchoolMinutes: 0, outsideSchoolMinutes: 840 },
        }),
        // No BunnyPad last week: nothing to compare.
        scholar("Cy Fictional", { outsideSchoolMinutes: 700 }),
      ]),
      lastWeekSchoolDays: 4,
    });
    expect(text).toContain(
      "<https://example.test/ava|Ava Fictional>: 4h a school day at school, up 40m from last week; 10m a day outside school, same as last week.",
    );
    expect(text).toContain(
      "<https://example.test/ben|Ben Fictional>: none at school; 1h 30m a day outside school, down 30m from last week.",
    );
    expect(text).toContain(
      "<https://example.test/cy|Cy Fictional>: none at school; 1h 40m a day outside school.",
    );
  });

  test("a small average still reads as time, not a dash", () => {
    const text = renderWeekScreenTime(
      week([scholar("Ava Fictional", { inSchoolMinutes: 3, outsideSchoolMinutes: 600 })]),
    );
    expect(text).toContain("under 1m a school day at school");
  });

  test("nothing to post when nobody used a BunnyPad", () => {
    expect(renderWeekScreenTime(week([scholar("Ava Fictional")]))).toBeNull();
    expect(renderWeekScreenTime(undefined)).toBeNull();
  });

  test("a Friday with no builds posts the roundup alone, and it is the day's thread", async () => {
    // Fri 2026-11-06, 2:05 PM HST.
    vi.setSystemTime(Date.parse("2026-11-07T00:05:00.000Z"));
    const t = convexTest(schema, modules);
    const { institutionId, scholarId } = await seedLinkedGroup(t, {
      withCompletion: true,
    });
    // Three evenings of 3h outside school.
    for (const dayKey of ["2026-11-02", "2026-11-03", "2026-11-04"]) {
      await foreground(t, scholarId, institutionId, dayKey, 18 * 60, 21 * 60);
    }

    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts();
    try {
      const first = await t.action(internal.eodCheckin.runDaily, {});
      expect(first).toEqual({ postedChannels: 1, skippedChannels: 0 });
      expect(slack.writes).toEqual(["post"]);
      expect(slack.posts[0]).toMatchObject({
        channel: "C123",
        metadata: { event_type: "rabbithole_eod_checkin" },
      });
      expect(slack.posts[0].thread_ts).toBeUndefined();
      const roundup = String(slack.posts[0].markdown_text);
      expect(roundup).toContain("**Screen time this week** (Sat Oct 31 – Fri Nov 6)");
      expect(roundup).toContain(`/school/screen-time?scholar=${scholarId}&end=2026-11-06|Kai>`);
      // The charts follow in the roundup's thread.
      expect(await scheduledChartPosts(t)).toEqual(["100.1"]);
      const checkin = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(checkin).toMatchObject({ lifecycle: "completed", threadTs: "100.1" });

      const second = await t.action(internal.eodCheckin.runDaily, {});
      expect(second).toEqual({ postedChannels: 0, skippedChannels: 1 });
      expect(slack.posts).toHaveLength(1);
    } finally {
      slack.restore();
    }
  });

  test("a Friday with builds posts them first, then the roundup as its own message", async () => {
    const friday = Date.parse("2026-11-07T00:05:00.000Z");
    vi.setSystemTime(friday);
    const t = convexTest(schema, modules);
    const { institutionId, scholarId } = await seedLinkedGroup(t);
    await foreground(t, scholarId, institutionId, "2026-11-03", 18 * 60, 21 * 60);
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      friday - 10_000,
    );

    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts();
    try {
      expect(
        await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {})),
      ).toEqual({ postedChannels: 1, skippedChannels: 0 });
      expect(slack.writes).toEqual(["upload", "post", "post"]);
      expect(slack.posts[0]).toMatchObject({
        text: "Today's builds (Friday, November 6)",
      });
      expect(slack.posts[1].thread_ts).toBeUndefined();
      expect(String(slack.posts[1].markdown_text)).toContain(
        "**Screen time this week**",
      );
      expect(await scheduledChartPosts(t)).toEqual(["200.1"]);
      // Activity updates go under the builds post.
      const checkin = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(checkin).toMatchObject({ lifecycle: "completed", threadTs: "100.1" });
    } finally {
      slack.restore();
    }
  });

  test("a failed builds post still lets the roundup out, and the retry posts only the builds", async () => {
    const friday = Date.parse("2026-11-07T00:05:00.000Z");
    vi.setSystemTime(friday);
    const t = convexTest(schema, modules);
    const { institutionId, scholarId } = await seedLinkedGroup(t);
    await foreground(t, scholarId, institutionId, "2026-11-03", 18 * 60, 21 * 60);
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      friday - 10_000,
    );

    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts([{ ok: false, error: "fatal_error" }]);
    const roundups = () =>
      slack.posts.filter((post) =>
        String(post.markdown_text).includes("**Screen time this week**"),
      );
    try {
      expect(
        await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {})),
      ).toEqual({ postedChannels: 0, skippedChannels: 1 });
      expect(slack.writes).toEqual(["upload", "post", "post"]);
      expect(slack.posts[0]).toMatchObject({
        text: "Today's builds (Friday, November 6)",
      });
      expect(roundups()).toHaveLength(1);
      expect(await scheduledChartPosts(t)).toEqual(["200.1"]);
      const pending = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(pending).toMatchObject({
        lifecycle: "reply_pending",
        retryAttempts: 1,
      });
      expect(pending?.threadTs).toBeUndefined();
      // Slack has the roundup; the retry finds it by its delivery id.
      slack.history.push({
        ok: true,
        messages: [
          {
            ts: "200.1",
            metadata: {
              event_type: "rabbithole_eod_checkin",
              event_payload: { delivery_id: `eod:${pending!._id}:screenTime` },
            },
          } satisfies Partial<SlackMessage>,
        ],
      });

      vi.setSystemTime(friday + 10 * 60_000);
      expect(
        await settleWithFakeTimers(
          t.action(internal.eodCheckin.runDaily, { sweepOnly: true }),
        ),
      ).toEqual({ postedChannels: 1, skippedChannels: 0 });
      expect(slack.writes).toEqual(["upload", "post", "post", "upload", "post"]);
      expect(slack.posts[2]).toMatchObject({
        text: "Today's builds (Friday, November 6)",
      });
      expect(roundups()).toHaveLength(1);
      const checkin = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      // The builds post is the day's thread, as on any build day.
      expect(checkin).toMatchObject({ lifecycle: "completed", threadTs: "300.1" });
    } finally {
      slack.restore();
    }
  });

  test("a roundup that landed stays the day's thread when the builds never make it", async () => {
    const friday = Date.parse("2026-11-07T00:05:00.000Z");
    vi.setSystemTime(friday);
    const t = convexTest(schema, modules);
    const { institutionId, scholarId } = await seedLinkedGroup(t);
    await foreground(t, scholarId, institutionId, "2026-11-03", 18 * 60, 21 * 60);
    await seedBuildTurn(
      t,
      await seedSession(t, scholarId, "Rocket Builder"),
      friday - 10_000,
    );
    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const failedBuilds = { ok: false, error: "fatal_error" };
    // The builds fail, the roundup lands, and the last retry's builds fail.
    const slack = stubSlackPosts([
      failedBuilds,
      { ok: true, ts: "200.1" },
      failedBuilds,
    ]);
    try {
      await settleWithFakeTimers(t.action(internal.eodCheckin.runDaily, {}));
      const pending = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      // One retry short of giving up.
      await t.run((ctx) => ctx.db.patch(pending!._id, { retryAttempts: 4 }));
      slack.history.push({
        ok: true,
        messages: [
          {
            ts: "200.1",
            metadata: {
              event_type: "rabbithole_eod_checkin",
              event_payload: { delivery_id: `eod:${pending!._id}:screenTime` },
            },
          } satisfies Partial<SlackMessage>,
        ],
      });

      vi.setSystemTime(friday + 10 * 60_000);
      await settleWithFakeTimers(
        t.action(internal.eodCheckin.runDaily, { sweepOnly: true }),
      );
      expect(slack.posts).toHaveLength(3);
      const checkin = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      // The builds ran out of retries; the hourly updates still go under
      // the roundup.
      expect(checkin).toMatchObject({ lifecycle: "failed", threadTs: "200.1" });
    } finally {
      slack.restore();
    }
  });

  test("a retry finds a roundup Slack already accepted and does not post it again", async () => {
    // Fri 2026-11-06, 2:05 PM HST.
    const friday = Date.parse("2026-11-07T00:05:00.000Z");
    vi.setSystemTime(friday);
    const t = convexTest(schema, modules);
    const { institutionId, scholarId } = await seedLinkedGroup(t);
    await foreground(t, scholarId, institutionId, "2026-11-03", 18 * 60, 21 * 60);

    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    const slack = stubSlackPosts([{ ok: false, error: "fatal_error" }]);
    try {
      expect(await t.action(internal.eodCheckin.runDaily, {})).toEqual({
        postedChannels: 0,
        skippedChannels: 1,
      });
      expect(slack.posts).toHaveLength(1);
      const pending = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(pending).toMatchObject({ lifecycle: "reply_pending", retryAttempts: 1 });
      expect(pending?.weekScreenTimeText).toContain("Screen time this week");
      slack.history.push({
        ok: true,
        messages: [
          {
            ts: "100.3",
            metadata: {
              event_type: "rabbithole_eod_checkin",
              event_payload: { delivery_id: `eod:${pending!._id}:screenTime` },
            },
          },
        ],
      });

      vi.setSystemTime(friday + 5 * 60_000);
      expect(
        await t.action(internal.eodCheckin.runDaily, { sweepOnly: true }),
      ).toEqual({ postedChannels: 1, skippedChannels: 0 });
      expect(slack.posts).toHaveLength(1);
      // The charts go to the roundup Slack had already accepted.
      expect(await scheduledChartPosts(t)).toEqual(["100.3"]);
      const checkin = await t.run(async (ctx) =>
        ctx.db.query("eodCheckins").unique(),
      );
      expect(checkin).toMatchObject({ lifecycle: "completed", threadTs: "100.3" });
    } finally {
      slack.restore();
    }
  });
});

async function scheduledChartPosts(t: ReturnType<typeof convexTest>) {
  const scheduled = await t.run((ctx) =>
    ctx.db.system.query("_scheduled_functions").collect(),
  );
  return scheduled
    .filter((job) => job.name.includes("eodScreenTimeCharts"))
    .map((job) => (job.args[0] as { roundupTs: string }).roundupTs);
}
