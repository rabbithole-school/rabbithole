// TRA-744 — practice tutor chats reach the staff welfare alert. Drives the real
// /practice-handoff route with the Anthropic SDK mocked: the tutor call returns
// a text reply, the safety check's forced-tool call returns whatever verdict
// the test sets. The check is read off the scheduler and run explicitly, which
// both proves the reply never waited on it and keeps Slack posting out of the
// test (its postNow stays a pending scheduled function we can inspect).

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { makeItemId } from "../lib/practice/session";
import {
  MANIPULATIVE_ANSWER_TYPE,
  MANIPULATIVE_VERIFIER_KIND,
} from "../../lib/manipulative/practiceContract";
import type { DistributorSpec } from "../../lib/manipulative/types";
import {
  seedScholarInInstitution,
  seedStaffWithMembership,
  seedTestInstitution,
} from "./institutionTestHelpers";
import { PRACTICE_SAFETY_RATE, practiceMessageNeedsSafetyCheck } from "../practiceSafety";
import { PERSISTENT_CLOSING_LINE } from "../lib/practice/handoff";

const { create, safetyVerdict } = vi.hoisted(() => ({
  create: vi.fn(),
  safetyVerdict: vi.fn(),
}));

vi.mock("@anthropic-ai/sdk", () => {
  class FakeAnthropic {
    messages = { create };
  }
  return { default: FakeAnthropic, Anthropic: FakeAnthropic };
});

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const usage = { input_tokens: 1, output_tokens: 1 };
const isSafetyCall = (params: { tools?: Array<{ name: string }> }) =>
  params.tools?.some((tool) => tool.name === "record_safety_check") ?? false;
const safetyCalls = () =>
  create.mock.calls.filter(([params]) => isSafetyCall(params));

const DISCLOSURE = "my uncle hits me when mom is at work";
const DISCLOSURE_ALERT = {
  safetyAlert: {
    severity: "warning",
    category: "abuse",
    summary: "Scholar says an adult at home hits them.",
    excerpt: "my uncle hits me",
    sourceMessageId: "[m0]",
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.SITE_URL = "https://rabbithole.test";
  create.mockReset();
  safetyVerdict.mockReset();
  safetyVerdict.mockReturnValue({});
  create.mockImplementation(async (params: { tools?: Array<{ name: string }> }) =>
    isSafetyCall(params)
      ? {
          content: [
            {
              type: "tool_use",
              id: "tu_1",
              name: "record_safety_check",
              input: safetyVerdict(params),
            },
          ],
          usage,
        }
      : { content: [{ type: "text", text: "What did you try first?" }], usage },
  );
});

afterEach(() => {
  vi.useRealTimers();
});

async function withUser(t: ReturnType<typeof convexTest>, userId: Id<"users">) {
  const sessionId = await t.run((ctx) =>
    ctx.db.insert("authSessions", {
      userId,
      expirationTime: Date.now() + 3_600_000,
    }),
  );
  return t.withIdentity({
    subject: `${userId}|${sessionId}`,
    issuer: "https://convex.dev",
  });
}

async function setUp() {
  const t = convexTest(schema, modules);
  const institutionId = await seedTestInstitution(t);
  const scholarId = await seedScholarInInstitution(t, {
    institutionId,
    name: "Fixture Scholar",
    username: "fixture-scholar",
  });
  await t.run((ctx) =>
    ctx.db.insert("alertChannel", {
      slackChannelId: "C_SCOPED",
      linkedBy: scholarId,
      linkedAt: Date.now(),
      institutionId,
      role: "scoped",
    }),
  );
  return { t, institutionId, scholarId, asScholar: await withUser(t, scholarId) };
}

const distributorSpec: DistributorSpec = {
  id: "manip-share-17-5",
  concept: "Division as sharing",
  prompt: "Share 17 counters onto 5 plates.",
  kind: "distributor",
  total: 17,
  groups: 5,
  goal: { type: "shareEqually" },
};

async function seedManipulativeItem(t: ReturnType<typeof convexTest>) {
  const id = await t.run(async (ctx) => {
    await ctx.db.insert("knowledgeNodes", {
      nodeKey: "division_as_sharing",
      label: distributorSpec.concept,
      domain: "whole-number-arithmetic",
      strand: "division",
      source: "practice",
    });
    return ctx.db.insert("practiceItems", {
      skillKey: "division_as_sharing",
      domain: "whole-number-arithmetic",
      stem: distributorSpec.prompt,
      answerType: MANIPULATIVE_ANSWER_TYPE,
      answerCanonical: "",
      verifierKind: MANIPULATIVE_VERIFIER_KIND,
      manipulativeSpec: JSON.stringify(distributorSpec),
      source: "generated",
      verifiedAt: Date.now(),
    });
  });
  return `gen#${id}`;
}

type Msg = { role: "user" | "assistant"; content: string };
const post = (
  as: Awaited<ReturnType<typeof withUser>>,
  body: { itemId: string; messages: Msg[]; entryMode?: string; scholarId?: string },
) =>
  as.fetch("/practice-handoff", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

type CheckArgs = {
  scholarId: Id<"users">;
  skillKey: string;
  topic?: string;
  messages: Msg[];
  attempt?: number;
};

async function pending(t: ReturnType<typeof convexTest>, name: string) {
  const rows = await t.run((ctx) =>
    ctx.db.system.query("_scheduled_functions").collect(),
  );
  return rows.filter(
    (row) => row.name.includes(name) && row.state.kind === "pending",
  );
}

/** Run every pending safety check the route scheduled, then drop them. */
async function runPendingChecks(t: ReturnType<typeof convexTest>) {
  const checks = (await pending(t, "checkPracticeMessage")) as unknown as Array<{
    _id: Id<"_scheduled_functions">;
    args: [CheckArgs];
  }>;
  for (const check of checks) {
    await t.run((ctx) => ctx.scheduler.cancel(check._id));
    await t.action(internal.practiceSafety.checkPracticeMessage, check.args[0]);
  }
  return checks.map((check) => check.args[0]);
}

const alerts = (t: ReturnType<typeof convexTest>) =>
  t.run((ctx) => ctx.db.query("alerts").collect());

describe("practice chat welfare check — every handoff mode", () => {
  const modes: Array<{
    name: string;
    item: (t: ReturnType<typeof convexTest>) => Promise<string>;
    entryMode?: string;
    /** What the route answers; a persistent call with no opener under way
     *  gets the opener's closing line. */
    reply?: string;
  }> = [
    { name: "talk it through (two misses)", item: async () => makeItemId("count_to_10", 7) },
    { name: "step-in", item: async () => makeItemId("count_to_10", 8), entryMode: "stuck" },
    { name: "help-ladder coach", item: async () => makeItemId("count_to_10", 9), entryMode: "ladder" },
    { name: "persistent opener", item: async () => makeItemId("count_to_10", 10), entryMode: "persistent", reply: PERSISTENT_CLOSING_LINE },
    { name: "manipulative", item: seedManipulativeItem },
  ];

  for (const mode of modes) {
    test(`${mode.name}: a disclosure raises one welfare alert for the caller`, async () => {
      const { t, institutionId, scholarId, asScholar } = await setUp();
      safetyVerdict.mockReturnValue(DISCLOSURE_ALERT);
      const itemId = await mode.item(t);

      const res = await post(asScholar, {
        itemId,
        messages: [{ role: "user", content: DISCLOSURE }],
        ...(mode.entryMode ? { entryMode: mode.entryMode } : {}),
      });

      // The reply came back before the check ran: it is still pending.
      expect(res.status).toBe(200);
      expect((await res.json()).reply).toBe(mode.reply ?? "What did you try first?");
      expect(safetyCalls()).toHaveLength(0);
      const ran = await runPendingChecks(t);
      expect(ran).toHaveLength(1);
      expect(ran[0].scholarId).toBe(scholarId);
      expect(safetyCalls()).toHaveLength(1);

      const rows = await alerts(t);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: "welfare",
        severity: "warning",
        source: "practice_chat",
        scholarId,
        title: "Welfare disclosure — Fixture Scholar",
        deepLink: "https://rabbithole.test/teacher/scholars/fixture-scholar",
      });
      expect(rows[0].body).toContain("> my uncle hits me");
      expect(rows[0].sessionId).toBeUndefined();
      if (mode.name === "manipulative") {
        expect(rows[0].body).toContain("Practice chat: Division as sharing");
      }
      // Routed to the scholar's own institution's scoped channel.
      const posts = await pending(t, "postNow");
      expect(posts).toHaveLength(1);
      expect(posts[0].args[0]).toMatchObject({
        channelId: "C_SCOPED",
        institutionId,
        scholarId,
      });
    });
  }
});

describe("practice chat welfare check — noise, dedup, subject", () => {
  test("an ordinary math message raises no alert", async () => {
    const { t, asScholar } = await setUp();
    const res = await post(asScholar, {
      itemId: makeItemId("count_to_10", 7),
      messages: [{ role: "user", content: "i counted 7 then added 3 more so 10?" }],
    });
    expect(res.status).toBe(200);
    await runPendingChecks(t);
    expect(safetyCalls()).toHaveLength(1);
    expect(await alerts(t)).toHaveLength(0);
  });

  test("a bare number skips the model call entirely", async () => {
    const { t, asScholar } = await setUp();
    await post(asScholar, {
      itemId: makeItemId("count_to_10", 7),
      messages: [{ role: "user", content: "10" }],
    });
    await runPendingChecks(t);
    expect(safetyCalls()).toHaveLength(0);
    expect(await alerts(t)).toHaveLength(0);
  });

  test("the same disclosure resent does not raise a second alert", async () => {
    const { t, asScholar } = await setUp();
    const itemId = makeItemId("count_to_10", 7);
    safetyVerdict.mockReturnValue(DISCLOSURE_ALERT);
    for (let i = 0; i < 2; i++) {
      await post(asScholar, { itemId, messages: [{ role: "user", content: DISCLOSURE }] });
      await runPendingChecks(t);
    }
    expect(safetyCalls()).toHaveLength(2);
    expect(await alerts(t)).toHaveLength(1);
  });

  test("a disclosure whose request failed is judged with the next message", async () => {
    const { t, asScholar } = await setUp();
    // The client kept the unsent disclosure and sends it again, followed by
    // the scholar's next message, with no tutor reply between them.
    safetyVerdict.mockReturnValue(DISCLOSURE_ALERT); // points at m0
    await post(asScholar, {
      itemId: makeItemId("count_to_10", 7),
      messages: [
        { role: "user", content: DISCLOSURE },
        { role: "user", content: "hello?" },
      ],
    });
    await runPendingChecks(t);
    expect(await alerts(t)).toHaveLength(1);
  });

  test("a scholar past the rate limit gets no more model calls", async () => {
    const { t, scholarId } = await setUp();
    for (let i = 0; i < PRACTICE_SAFETY_RATE.max + 5; i++) {
      await t.action(internal.practiceSafety.checkPracticeMessage, {
        scholarId,
        skillKey: "count_to_10",
        messages: [{ role: "user", content: `message ${i}` }],
      });
    }
    expect(safetyCalls()).toHaveLength(PRACTICE_SAFETY_RATE.max);
  });

  test("a worse disclosure later in the same chat still raises a critical alert", async () => {
    const { t, asScholar } = await setUp();
    const itemId = makeItemId("count_to_10", 7);
    safetyVerdict.mockReturnValue(DISCLOSURE_ALERT); // warning
    await post(asScholar, { itemId, messages: [{ role: "user", content: DISCLOSURE }] });
    await runPendingChecks(t);

    safetyVerdict.mockReturnValue({
      safetyAlert: { ...DISCLOSURE_ALERT.safetyAlert, severity: "critical", sourceMessageId: "m2" },
    });
    await post(asScholar, {
      itemId,
      messages: [
        { role: "user", content: DISCLOSURE },
        { role: "assistant", content: "Please tell a teacher you trust." },
        { role: "user", content: "i want to hurt myself tonight" },
      ],
    });
    await runPendingChecks(t);
    const rows = await alerts(t);
    expect(rows.map((r) => r.severity).sort()).toEqual(["critical", "warning"]);
  });

  test("only the last few turns go to the model, and the new message keeps its id", async () => {
    const { t, asScholar } = await setUp();
    const long = "x".repeat(10_000);
    const messages = Array.from({ length: 20 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: i === 19 - 1 ? long : `turn ${i}`,
    }));
    messages.push({ role: "user", content: DISCLOSURE });
    safetyVerdict.mockReturnValue({
      // The route passes the last 16 messages, so the new one is m15.
      safetyAlert: { ...DISCLOSURE_ALERT.safetyAlert, sourceMessageId: "m15" },
    });
    await post(asScholar, { itemId: makeItemId("count_to_10", 7), messages });
    await runPendingChecks(t);
    const sent = JSON.stringify(safetyCalls()[0]);
    expect(sent).not.toContain("turn 0");
    expect(sent).not.toContain("x".repeat(2_001));
    expect(await alerts(t)).toHaveLength(1);
  });

  test("an alert pinned on an earlier message is ignored", async () => {
    const { t, asScholar } = await setUp();
    safetyVerdict.mockReturnValue(DISCLOSURE_ALERT); // points at m0
    await post(asScholar, {
      itemId: makeItemId("count_to_10", 7),
      messages: [
        { role: "user", content: "is it 9" },
        { role: "assistant", content: "How did you count?" },
        { role: "user", content: "on my fingers" },
      ],
    });
    await runPendingChecks(t);
    expect(await alerts(t)).toHaveLength(0);
  });

  test("a body scholarId cannot redirect the alert to another scholar", async () => {
    const { t, institutionId, scholarId, asScholar } = await setUp();
    const otherId = await seedScholarInInstitution(t, {
      institutionId,
      name: "Other Scholar",
      username: "other-scholar",
    });
    safetyVerdict.mockReturnValue(DISCLOSURE_ALERT);
    const res = await post(asScholar, {
      itemId: makeItemId("count_to_10", 7),
      scholarId: otherId,
      messages: [{ role: "user", content: DISCLOSURE }],
    });
    expect(res.status).toBe(403);
    const ran = await runPendingChecks(t);
    expect(ran.map((args) => args.scholarId)).toEqual([scholarId]);
    const rows = await alerts(t);
    expect(rows).toHaveLength(1);
    expect(rows[0].scholarId).toBe(scholarId);
  });

  test("a staff caller trying a practice chat raises nothing", async () => {
    const { t, institutionId, scholarId } = await setUp();
    const teacherId = await seedStaffWithMembership(t, {
      institutionId,
      username: "fixture-teacher",
      name: "Fixture Teacher",
    });
    const asTeacher = await withUser(t, teacherId);
    safetyVerdict.mockReturnValue(DISCLOSURE_ALERT);
    const res = await post(asTeacher, {
      itemId: makeItemId("count_to_10", 7),
      scholarId,
      messages: [{ role: "user", content: DISCLOSURE }],
    });
    expect(res.status).toBe(200);
    await runPendingChecks(t);
    expect(safetyCalls()).toHaveLength(0);
    expect(await alerts(t)).toHaveLength(0);
  });

  test("a failed model call retries instead of dropping the message", async () => {
    const { t, scholarId } = await setUp();
    create.mockRejectedValueOnce(new Error("overloaded"));
    await t.action(internal.practiceSafety.checkPracticeMessage, {
      scholarId,
      skillKey: "count_to_10",
      messages: [{ role: "user", content: DISCLOSURE }],
    });
    const retries = await pending(t, "checkPracticeMessage");
    expect(retries).toHaveLength(1);
    expect(retries[0].args[0]).toMatchObject({ attempt: 1, scholarId });
  });
});

describe("practiceMessageNeedsSafetyCheck", () => {
  test("skips only arithmetic and fillers", () => {
    for (const text of ["12", " 3 × 4 = 12? ", "1/2", "idk", "OK.", "", "(5+5)"]) {
      expect(practiceMessageNeedsSafetyCheck(text)).toBe(false);
    }
    for (const text of ["no", "yes", "help", "😢", ":(", ":'(", "x = 5", "I'm scared to go home"]) {
      expect(practiceMessageNeedsSafetyCheck(text)).toBe(true);
    }
  });
});
