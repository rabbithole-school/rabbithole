import { convexTest, type TestConvex } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  COME_OVER_ALERT_KIND,
  buildPracticeComeOverMessage,
  comeOverPracticeDedupKey,
  comeOverPracticeOffHoursDedupKey,
  isPracticeComeOver,
} from "../comeOverAlert";
import {
  askAfterLastAnswer,
  ASK_SPACING_MS,
  MAX_ASKS_PER_SITTING,
  paceAllowsAsk,
  PRACTICE_COME_OVER_MODEL,
  SITTING_SCAN_LIMIT,
  sittingOf,
} from "../practiceComeOver";
import {
  seedScholarInInstitution,
  seedStaffWithMembership,
  seedTestInstitution,
} from "./institutionTestHelpers";

/**
 * The practice come-over question (convex/practiceComeOver.ts): when it is
 * asked, when it stops, and how a yes becomes the shared come-over page. The
 * model is mocked; these tests run what `submitAnswer` schedules after a
 * counted miss.
 */

const { create } = vi.hoisted(() => ({ create: vi.fn() }));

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

type TC = TestConvex<typeof schema>;

const MINUTE = 60_000;
const SKILL = "subtract_2digit_regroup";
const DOMAIN = "whole-number-arithmetic";
const EVIDENCE =
  "nine minutes on regrouping subtraction, five wrong in a row, and 404 given twice for 512 − 128";

function reply(verdict: "YES" | "NO" | "UNSURE", evidence = verdict === "YES" ? EVIDENCE : "") {
  return {
    stop_reason: "end_turn",
    content: [
      {
        type: "text",
        text: JSON.stringify({ reason: "One sentence.", verdict, minute: 4, evidence }),
      },
    ],
    usage: { input_tokens: 900, output_tokens: 300 },
  };
}

beforeEach(() => {
  create.mockReset();
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function seedWorld(t: TC) {
  const institutionId = await seedTestInstitution(t, { slug: "home-school" });
  const scholarId = await seedScholarInInstitution(t, {
    institutionId,
    name: "Hoku Makani",
    username: "hoku-practice",
  });
  await t.run((ctx) =>
    ctx.db.insert("alertChannel", {
      slackChannelId: "C_HOME",
      linkedBy: scholarId,
      linkedAt: Date.now(),
      institutionId,
      role: "scoped",
    }),
  );
  return { institutionId, scholarId };
}

function at(ms: number) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ms);
}

/**
 * One answer at `ms`, as `submitAnswer` records a counted review answer, then
 * the scheduled question it triggers after a miss.
 */
async function answer(
  t: TC,
  scholarId: Id<"users">,
  ms: number,
  outcome: "right" | "wrong" | "dont_know",
): Promise<Id<"practiceAttempts">> {
  at(ms);
  const correct = outcome === "right";
  const attemptId = await t.run((ctx) =>
    ctx.db.insert("practiceAttempts", {
      scholarId,
      nodeKey: SKILL,
      domain: DOMAIN,
      correct,
      lane: "review",
      breakerEligible: true,
      createdAt: ms,
      ...(outcome === "dont_know"
        ? { explanationReason: "dont_know" as const }
        : { answerText: correct ? "384" : "404" }),
      ...(correct ? {} : { stemSnapshot: "512 - 128 = ?" }),
    }),
  );
  if (!correct) {
    await t.action(internal.practiceComeOver.ask, { scholarId, attemptId });
  }
  return attemptId;
}

async function comeOverAlerts(t: TC) {
  return await t.run((ctx) =>
    ctx.db
      .query("alerts")
      .filter((q) => q.eq(q.field("kind"), COME_OVER_ALERT_KIND))
      .collect(),
  );
}

async function slackPosts(t: TC) {
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return jobs
    .filter((j) => j.name.includes("slackNotifications") && j.name.includes("postNow"))
    .map((j) => j.args[0] as { channelId: string; text: string });
}

// A Wednesday morning, Chicago (CST, UTC-6).
const START = Date.parse("2026-12-09T16:00:00Z");

describe("practice come-over: when it asks", () => {
  test("three misses and a yes raise one page", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    create.mockResolvedValue(reply("YES"));

    const first = await answer(t, w.scholarId, START, "wrong");
    await answer(t, w.scholarId, START + MINUTE, "wrong");
    expect(create).not.toHaveBeenCalled();
    await answer(t, w.scholarId, START + 2 * MINUTE, "dont_know");
    expect(create).toHaveBeenCalledTimes(1);

    const request = create.mock.calls[0][0];
    expect(request.model).toBe(PRACTICE_COME_OVER_MODEL);
    expect(request.output_config.format.type).toBe("json_schema");
    expect(request.messages[0].content).toContain("Practice sitting. 3 answers over 2.0 minutes.");
    expect(request.messages[0].content).toContain("problem: 512 - 128 = ? | answer: 404 | WRONG");
    expect(request.messages[0].content).toContain("answer: Don't know | WRONG");

    const alerts = await comeOverAlerts(t);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      kind: "come_over",
      scholarId: w.scholarId,
      dedupKey: comeOverPracticeDedupKey(first),
      title: "Hoku Makani may need you in practice",
      body: "Nine minutes on regrouping subtraction, five wrong in a row, and 404 given twice for 512 − 128.",
    });
    expect(alerts[0].sessionId).toBeUndefined();
    expect(alerts[0].deepLink).toContain("/teacher/scholars/hoku-practice/skills");
    expect(isPracticeComeOver(alerts[0])).toBe(true);

    const posts = await slackPosts(t);
    expect(posts.map((p) => p.channelId)).toEqual(["C_HOME"]);
    expect(posts[0].text).toContain("🙋 **Hoku Makani may need you in practice**");

    const usage = await t.run((ctx) => ctx.db.query("usageEvents").collect());
    expect(usage.map((u) => u.source)).toEqual(["practice-come-over"]);
  });

  test.each([
    ["NO", reply("NO")],
    ["UNSURE", reply("UNSURE")],
    ["an unreadable answer", { stop_reason: "end_turn", content: [{ type: "text", text: "not json" }], usage: {} }],
  ])("%s posts nothing", async (_label, response) => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    create.mockResolvedValue(response);
    for (let i = 0; i < 3; i += 1) await answer(t, w.scholarId, START + i * MINUTE, "wrong");
    expect(create).toHaveBeenCalledTimes(1);
    expect(await comeOverAlerts(t)).toHaveLength(0);
    expect(await slackPosts(t)).toHaveLength(0);
  });

  test("a later miss re-asks, and a yes then pages", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    create.mockResolvedValueOnce(reply("NO")).mockResolvedValueOnce(reply("YES"));

    const first = await answer(t, w.scholarId, START, "wrong");
    await answer(t, w.scholarId, START + MINUTE, "wrong");
    await answer(t, w.scholarId, START + 2 * MINUTE, "wrong");
    // A right answer breaks the run but not the sitting: it asks nothing.
    await answer(t, w.scholarId, START + 3 * MINUTE, "right");
    expect(create).toHaveBeenCalledTimes(1);
    expect(await comeOverAlerts(t)).toHaveLength(0);

    await answer(t, w.scholarId, START + 4 * MINUTE, "wrong");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0].messages[0].content).toContain("Practice sitting. 5 answers");
    const alerts = await comeOverAlerts(t);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].dedupKey).toBe(comeOverPracticeDedupKey(first));
    expect(await slackPosts(t)).toHaveLength(1);
  });

  test("nothing more is asked after a yes in the same sitting", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    create.mockResolvedValue(reply("YES"));
    for (let i = 0; i < 3; i += 1) await answer(t, w.scholarId, START + i * MINUTE, "wrong");
    expect(create).toHaveBeenCalledTimes(1);

    await answer(t, w.scholarId, START + 3 * MINUTE, "wrong");
    await answer(t, w.scholarId, START + 4 * MINUTE, "dont_know");
    expect(create).toHaveBeenCalledTimes(1);
    expect(await comeOverAlerts(t)).toHaveLength(1);
    expect(await slackPosts(t)).toHaveLength(1);
  });

  test("a new sitting after a 30-minute gap starts fresh", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    create.mockResolvedValue(reply("YES"));
    for (let i = 0; i < 3; i += 1) await answer(t, w.scholarId, START + i * MINUTE, "wrong");
    expect(create).toHaveBeenCalledTimes(1);

    // 31 minutes later: the old run of misses doesn't carry over, and the
    // first sitting's yes doesn't silence this one.
    const later = START + 2 * MINUTE + 31 * MINUTE;
    const second = await answer(t, w.scholarId, later, "wrong");
    await answer(t, w.scholarId, later + MINUTE, "wrong");
    expect(create).toHaveBeenCalledTimes(1);
    await answer(t, w.scholarId, later + 2 * MINUTE, "wrong");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0].messages[0].content).toContain("Practice sitting. 3 answers");

    const alerts = await comeOverAlerts(t);
    expect(alerts.map((a) => a.dedupKey)).toContain(comeOverPracticeDedupKey(second));
    expect(alerts).toHaveLength(2);
    expect(await slackPosts(t)).toHaveLength(2);
  });

  test("answers that don't count are left out of the sitting and ask nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    create.mockResolvedValue(reply("YES"));
    await answer(t, w.scholarId, START, "wrong");
    await answer(t, w.scholarId, START + MINUTE, "wrong");
    // A retry, a Quick Facts miss and a teacher's miss in between.
    const skipped = await t.run(async (ctx) => [
      await ctx.db.insert("practiceAttempts", {
        scholarId: w.scholarId, nodeKey: SKILL, correct: false, lane: "review",
        retry: true, createdAt: START + 1.2 * MINUTE,
      }),
      await ctx.db.insert("practiceAttempts", {
        scholarId: w.scholarId, nodeKey: SKILL, correct: false, lane: "review",
        breakerEligible: false, createdAt: START + 1.4 * MINUTE,
      }),
    ]);
    for (const attemptId of skipped) {
      await t.action(internal.practiceComeOver.ask, { scholarId: w.scholarId, attemptId });
    }
    expect(create).not.toHaveBeenCalled();
    await answer(t, w.scholarId, START + 2 * MINUTE, "wrong");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].messages[0].content).toContain("Practice sitting. 3 answers");
  });

  test("a right answer that doesn't count still ends the run, and stays out of what the model reads", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    create.mockResolvedValue(reply("NO"));
    await answer(t, w.scholarId, START, "wrong");
    await answer(t, w.scholarId, START + MINUTE, "wrong");
    // A right Quick Facts answer: in a counted lane, but it doesn't count.
    await t.run((ctx) =>
      ctx.db.insert("practiceAttempts", {
        scholarId: w.scholarId, nodeKey: SKILL, correct: true, lane: "review",
        breakerEligible: false, answerText: "7", createdAt: START + 1.5 * MINUTE,
      }),
    );
    await answer(t, w.scholarId, START + 2 * MINUTE, "wrong");
    expect(create).not.toHaveBeenCalled();
    await answer(t, w.scholarId, START + 3 * MINUTE, "wrong");
    await answer(t, w.scholarId, START + 4 * MINUTE, "wrong");
    expect(create).toHaveBeenCalledTimes(1);
    const timeline = create.mock.calls[0][0].messages[0].content as string;
    expect(timeline).toContain("Practice sitting. 5 answers");
    expect(timeline).not.toContain("answer: 7");
  });

  test("a model error pages nothing and doesn't throw", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    create.mockRejectedValue(new Error("overloaded_error"));
    await answer(t, w.scholarId, START, "wrong");
    await answer(t, w.scholarId, START + MINUTE, "wrong");
    await expect(answer(t, w.scholarId, START + 2 * MINUTE, "wrong")).resolves.toBeDefined();
    expect(create).toHaveBeenCalledTimes(1);
    expect(await comeOverAlerts(t)).toHaveLength(0);
    expect(await slackPosts(t)).toHaveLength(0);
  });
});

describe("practice come-over keeps its pace", () => {
  test("a miss inside 2 minutes of the last ask asks nothing; the next one after asks about the whole sitting", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    create.mockResolvedValue(reply("NO"));
    const SECOND = 1_000;
    await answer(t, w.scholarId, START, "wrong");
    await answer(t, w.scholarId, START + 15 * SECOND, "wrong");
    const asked = await answer(t, w.scholarId, START + 30 * SECOND, "wrong");
    expect(create).toHaveBeenCalledTimes(1);
    expect((await t.run((ctx) => ctx.db.get(asked)))?.comeOverAskedAt).toBe(START + 30 * SECOND);

    const skipped = await answer(t, w.scholarId, START + 45 * SECOND, "wrong");
    await answer(t, w.scholarId, START + 30 * SECOND + ASK_SPACING_MS - SECOND, "dont_know");
    expect(create).toHaveBeenCalledTimes(1);
    expect((await t.run((ctx) => ctx.db.get(skipped)))?.comeOverAskedAt).toBeUndefined();

    await answer(t, w.scholarId, START + 30 * SECOND + ASK_SPACING_MS, "wrong");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0].messages[0].content).toContain("Practice sitting. 6 answers");
  });

  test(`a sitting is asked at most ${MAX_ASKS_PER_SITTING} times`, async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    create.mockResolvedValue(reply("NO"));
    for (let i = 0; i < MAX_ASKS_PER_SITTING + 4; i += 1) {
      await answer(t, w.scholarId, START + i * ASK_SPACING_MS, "wrong");
    }
    expect(create).toHaveBeenCalledTimes(MAX_ASKS_PER_SITTING);
  });

  test("a read that can't find the sitting's start asks nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    create.mockResolvedValue(reply("NO"));
    const STEP = 5_000;
    const seedRights = (from: number) =>
      t.run(async (ctx) => {
        for (let i = 0; i < SITTING_SCAN_LIMIT; i += 1) {
          await ctx.db.insert("practiceAttempts", {
            scholarId: w.scholarId, nodeKey: SKILL, correct: true, lane: "review",
            breakerEligible: true, answerText: "384", createdAt: from + i * STEP,
          });
        }
      });
    await seedRights(START);
    const end = START + SITTING_SCAN_LIMIT * STEP;
    for (let i = 0; i < 3; i += 1) await answer(t, w.scholarId, end + i * MINUTE, "wrong");
    expect(create).not.toHaveBeenCalled();

    // The same misses after a 31-minute break: the sitting's start is in reach.
    const later = end + 2 * MINUTE + 31 * MINUTE;
    for (let i = 0; i < 3; i += 1) await answer(t, w.scholarId, later + i * MINUTE, "wrong");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].messages[0].content).toContain("Practice sitting. 3 answers");
  });
});

/**
 * School hours (Andy, 2026-12-06), shared with the chat page. The fixture
 * school runs 08:00 to 15:00, Monday to Friday, on Chicago time.
 */
describe("practice come-over keeps to school hours", () => {
  async function seedSchoolHours(t: TC, institutionId: Id<"institutions">) {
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

  test("a yes in the evening is recorded, not posted, and ends the sitting's asks", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedSchoolHours(t, w.institutionId);
    create.mockResolvedValue(reply("YES"));
    const evening = Date.parse("2026-12-10T01:00:00Z"); // Wednesday 7 pm
    const first = await answer(t, w.scholarId, evening, "wrong");
    await answer(t, w.scholarId, evening + MINUTE, "wrong");
    await answer(t, w.scholarId, evening + 2 * MINUTE, "wrong");

    const alerts = await comeOverAlerts(t);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].dedupKey).toBe(comeOverPracticeOffHoursDedupKey(first));
    expect(isPracticeComeOver(alerts[0])).toBe(true);
    expect(await slackPosts(t)).toHaveLength(0);

    await answer(t, w.scholarId, evening + 3 * MINUTE, "wrong");
    expect(create).toHaveBeenCalledTimes(1);
  });

  test("a yes during the school day posts", async () => {
    const t = convexTest(schema, modules);
    const w = await seedWorld(t);
    await seedSchoolHours(t, w.institutionId);
    create.mockResolvedValue(reply("YES"));
    for (let i = 0; i < 3; i += 1) await answer(t, w.scholarId, START + i * MINUTE, "wrong");
    expect(await slackPosts(t)).toHaveLength(1);
  });
});

describe("the trigger in submitAnswer", () => {
  async function setup() {
    const t = convexTest(schema, modules);
    await t.mutation(internal.practiceSkills.seedGraph, {});
    const w = await seedWorld(t);
    const teacherId = await seedStaffWithMembership(t, {
      institutionId: w.institutionId,
      name: "Sloane Kahale",
    });
    const now = Date.now();
    const itemId = `gen#${await t.run(async (ctx) => {
      await ctx.db.insert("practiceMastery", {
        scholarId: w.scholarId,
        skillKey: SKILL,
        domain: DOMAIN,
        repetition: 1,
        halfLifeDays: 2,
        lastPracticedAt: now - 86_400_000,
        frontier: true,
        source: "practice",
        updatedAt: now - 86_400_000,
      });
      return await ctx.db.insert("practiceItems", {
        skillKey: SKILL,
        domain: DOMAIN,
        stem: "52 - 38 = ?",
        answerType: "integer",
        answerCanonical: "14",
        source: "generated",
        verifiedAt: now,
      });
    })}`;
    const as = async (userId: Id<"users">) => {
      const sessionId = await t.run((ctx) =>
        ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 3_600_000 }),
      );
      return t.withIdentity({ subject: `${userId}|${sessionId}`, issuer: "https://convex.dev" });
    };
    return { t, ...w, itemId, asScholar: await as(w.scholarId), asTeacher: await as(teacherId) };
  }

  async function questionJobs(t: TC) {
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    return jobs.filter((j) => j.name.includes("practiceComeOver"));
  }

  test("a scholar's own counted miss schedules the question", async () => {
    const s = await setup();
    const res = await s.asScholar.mutation(api.practiceSkills.submitAnswer, {
      scholarId: s.scholarId,
      itemId: s.itemId,
      answer: "24",
      servedLane: "required",
    });
    expect(res.correct).toBe(false);
    const [job] = await questionJobs(s.t);
    expect(job?.args[0]).toEqual({ scholarId: s.scholarId, attemptId: res.attemptId });
    const stored = await s.t.run((ctx) => ctx.db.system.get("_scheduled_functions", job._id));
    expect(stored?.state.kind).toBe("pending");
  });

  test("a right answer schedules nothing", async () => {
    const s = await setup();
    await s.asScholar.mutation(api.practiceSkills.submitAnswer, {
      scholarId: s.scholarId,
      itemId: s.itemId,
      answer: "14",
      servedLane: "required",
    });
    expect(await questionJobs(s.t)).toHaveLength(0);
  });

  test.each([
    ["a teacher's submission", "teacher", {}],
    ["an offline replay", "scholar", { replay: true }],
    ["a Quick Facts submission", "scholar", { suppressBreaker: true }],
  ] as const)("%s never asks", async (_label, who, extra) => {
    const s = await setup();
    const caller = who === "teacher" ? s.asTeacher : s.asScholar;
    const res = await caller.mutation(api.practiceSkills.submitAnswer, {
      scholarId: s.scholarId,
      itemId: s.itemId,
      answer: "24",
      servedLane: "required",
      ...extra,
    });
    expect(res.correct).toBe(false);
    expect(await questionJobs(s.t)).toHaveLength(0);
  });
});

describe("pure pieces", () => {
  test("asks at the third miss in a row and after every later miss, never after a right answer", () => {
    const run = (marks: string) => [...marks].map((m) => ({ correct: m === "R" }));
    expect(askAfterLastAnswer(run("WW"))).toBe(false);
    expect(askAfterLastAnswer(run("WWW"))).toBe(true);
    expect(askAfterLastAnswer(run("WRWW"))).toBe(false);
    expect(askAfterLastAnswer(run("WWWR"))).toBe(false);
    expect(askAfterLastAnswer(run("WWWRW"))).toBe(true);
    expect(askAfterLastAnswer([])).toBe(false);
  });

  test("a sitting runs back to the first gap of more than 30 minutes", () => {
    const row = (id: string, minute: number) =>
      ({
        _id: id as Id<"practiceAttempts">,
        _creationTime: minute * MINUTE,
        createdAt: minute * MINUTE,
        correct: false,
        lane: "review",
      }) as const;
    // Newest first: 100, 70 (a 30-minute gap: same sitting), 39 (31: a new one).
    const rows = [row("c", 100), row("b", 70), row("a", 39)];
    const fromC = sittingOf(rows, "c" as Id<"practiceAttempts">);
    expect(fromC?.answers.map((r) => r._id)).toEqual(["b", "c"]);
    expect(fromC?.startFound).toBe(true);
    const fromA = sittingOf(rows, "a" as Id<"practiceAttempts">);
    expect(fromA?.answers.map((r) => r._id)).toEqual(["a"]);
    expect(fromA?.startFound).toBe(false);
    expect(sittingOf(rows, "z" as Id<"practiceAttempts">)).toBeNull();
  });

  test("a right answer that doesn't count joins the run, never the answers; a miss that doesn't count joins neither", () => {
    const row = (id: string, minute: number, correct: boolean, breakerEligible?: boolean) => ({
      _id: id as Id<"practiceAttempts">,
      _creationTime: minute * MINUTE,
      createdAt: minute * MINUTE,
      correct,
      lane: "review" as const,
      ...(breakerEligible === undefined ? {} : { breakerEligible }),
    });
    const rows = [
      row("e", 5, false),
      row("d", 4, false, false),
      row("c", 3, true, false),
      row("b", 2, false),
      row("a", 1, false),
    ];
    const sitting = sittingOf(rows, "e" as Id<"practiceAttempts">);
    expect(sitting?.answers.map((r) => r._id)).toEqual(["a", "b", "e"]);
    expect(sitting?.run.map((r) => r._id)).toEqual(["a", "b", "c", "e"]);
    expect(askAfterLastAnswer(sitting!.run)).toBe(false);
  });

  test("the pace allows one ask per 2 minutes and 20 per sitting", () => {
    const now = 10 * ASK_SPACING_MS;
    expect(paceAllowsAsk([{}, {}], now)).toBe(true);
    expect(paceAllowsAsk([{ comeOverAskedAt: now - ASK_SPACING_MS }], now)).toBe(true);
    expect(paceAllowsAsk([{ comeOverAskedAt: now - ASK_SPACING_MS + 1 }], now)).toBe(false);
    const asked = Array.from({ length: MAX_ASKS_PER_SITTING }, (_, i) => ({ comeOverAskedAt: i }));
    expect(paceAllowsAsk(asked, now)).toBe(false);
    expect(paceAllowsAsk(asked.slice(1), now)).toBe(true);
  });

  test("the page reads like the chat page", () => {
    expect(
      buildPracticeComeOverMessage({ scholarName: "Hoku Makani", evidence: "four Don't knows on long division" }),
    ).toEqual({
      title: "Hoku Makani may need you in practice",
      body: "Four Don't knows on long division.",
    });
  });
});
