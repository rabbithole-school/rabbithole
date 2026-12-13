// The scorer keeps what nothing changed (lib/competencyCarry.ts): a fit
// verdict is decided once per (piece, competency), and a competency with the
// same fit pieces and placement rubric keeps its row. Anthropic is faked the
// way competencyScores.test.ts fakes it; the framework is mutated in place
// (and restored) to stand in for a version bump, a new competency and a
// rubric edit. Every person is made up (the makeWorld cast).

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { makeSession, makeWorld, type WorldScholar } from "./factories/world";
import { HUMANITIES, scoredCompetencies, type Competency } from "../../shared/competencyFrameworks";
import { buildFitUserMessage } from "../lib/competencyPrompts";
import "../competencyScoring";

const createModel = vi.fn();
vi.mock("@anthropic-ai/sdk", () => {
  class FakeAnthropic {
    messages = { create: createModel };
  }
  return { default: FakeAnthropic, Anthropic: FakeAnthropic };
});

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const _make = () => convexTest(schema, modules);
type T = ReturnType<typeof _make>;

const framework = HUMANITIES as unknown as { version: number; competencies: Competency[] };
const original = { version: framework.version, competencies: [...framework.competencies] };
const originalGuidance = new Map(framework.competencies.map((c) => [c.key, c.fitGuidance]));

afterEach(() => {
  createModel.mockReset();
  vi.unstubAllEnvs();
  framework.version = original.version;
  framework.competencies.splice(0, framework.competencies.length, ...original.competencies);
  for (const c of framework.competencies) {
    (c as { fitGuidance?: string }).fitGuidance = originalGuidance.get(c.key);
  }
});

const SENTENCE = "The sea turtle swam slowly across the warm blue lagoon at dawn.";
const OTHER = "The volcano rumbled loudly and the whole island shook all night.";
const essay = (sentence = SENTENCE, n = 7) => Array.from({ length: n }, () => sentence).join(" ");

async function seedWritingBox(t: T, scholar: WorldScholar, title: string) {
  const sessionId = await makeSession(t, scholar, { title, lastMessageAt: Date.now() });
  return await t.run((ctx) =>
    ctx.db.insert("artifacts", { sessionId, title, content: essay(), lastEditedBy: "scholar", type: "text" }),
  );
}

function toolReply(name: string, input: unknown) {
  return {
    content: [{ type: "tool_use", id: "t", name, input }],
    stop_reason: "tool_use",
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

type Params = { tools: Array<{ name: string }>; messages: Array<{ content: string }> };

/** `ideas` fits every piece; nothing else fits. Placements cycle `levels`. */
function fakeModel(levels: number[] = [5, 3.5, 4]) {
  let run = 0;
  createModel.mockImplementation(async (params: Params) => {
    if (params.tools[0].name === "record_task_fit") {
      const ids = [...params.messages[0].content.matchAll(/^## (\w+) —/gm)].map((m) => m[1]);
      return toolReply("record_task_fit", {
        competencies: scoredCompetencies(HUMANITIES).map((c) => ({
          key: c.key,
          fitPieceIds: c.key === "ideas" ? ids : [],
          notFitPieceIds: c.key === "ideas" ? [] : ids,
          notElicited: [],
        })),
      });
    }
    const level = levels[run++ % levels.length];
    return toolReply("record_placement", {
      level,
      low: level - 0.5,
      high: level + 0.5,
      strengths: [{ point: `strength at ${level}`, quote: "warm blue lagoon" }],
      weaknesses: [],
      rationale: `run at ${level}`,
    });
  });
}

const callsTo = (tool: string) =>
  createModel.mock.calls.filter(([p]) => (p as Params).tools[0].name === tool) as Array<[Params]>;

async function setup() {
  const t = _make();
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
  const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
  const scholar = world.schools[0].scholars[0];
  const boxes: Id<"artifacts">[] = [];
  for (const title of ["Turtles", "Volcanoes", "Canoes"]) boxes.push(await seedWritingBox(t, scholar, title));
  fakeModel();
  return { t, scholar, boxes };
}

const score = (t: T, scholarId: Id<"users">, force?: boolean) =>
  t.action(internal.competencyScoring.scoreScholar, { scholarId, ...(force ? { force } : {}) });

const allRows = (t: T) => t.run((ctx) => ctx.db.query("competencyScores").collect());
const currentByKey = async (t: T) =>
  new Map((await allRows(t)).filter((r) => !r.isSuperseded).map((r) => [r.competency, r]));

describe("stable scores", () => {
  test("a framework bump with unchanged evidence makes no calls and writes no rows", async () => {
    const { t, scholar } = await setup();
    const first = await score(t, scholar.id);
    expect(first).toMatchObject({ status: "scored", calls: 4, kept: 0, levels: { ideas: 4 } });
    const before = await allRows(t);
    expect(await t.run((ctx) => ctx.db.query("competencyFitVerdicts").collect())).toHaveLength(3);

    framework.version += 1;
    createModel.mockClear();
    const second = await score(t, scholar.id);
    expect(second).toMatchObject({ status: "scored", calls: 0, fitQuestions: 0, kept: 10, levels: { ideas: 4 } });
    expect(createModel).not.toHaveBeenCalled();
    const after = await allRows(t);
    expect(after).toHaveLength(before.length);
    expect(after.every((r) => !r.isSuperseded && r.frameworkVersion === framework.version)).toBe(true);

    // And the pass after that takes the fast path.
    expect(await score(t, scholar.id)).toMatchObject({ status: "skipped" });
  });

  test("a changed piece is the only fit question, and only the competency it fits is re-placed", async () => {
    const { t, scholar, boxes } = await setup();
    await score(t, scholar.id);
    await t.run((ctx) => ctx.db.patch(boxes[1], { content: essay(OTHER, 8), revision: 2 }));
    createModel.mockClear();

    const result = await score(t, scholar.id);
    expect(result).toMatchObject({ status: "scored", calls: 4, kept: 9 });
    const fitCalls = callsTo("record_task_fit");
    expect(fitCalls).toHaveLength(1);
    const asked = [...fitCalls[0][0].messages[0].content.matchAll(/Still to sort: ([^.]+)\./g)].map((m) => m[1]);
    // One open piece, the same one, for every competency it can speak to.
    expect(new Set(asked).size).toBe(1);
    expect(asked[0]).not.toContain(",");
    expect(callsTo("record_placement")).toHaveLength(3);
    const rows = await currentByKey(t);
    expect(rows.get("ideas")?.pieceCount).toBe(3);
  });

  test("a new competency is judged alone and the others keep their rows", async () => {
    const { t, scholar } = await setup();
    const inferenceAt = framework.competencies.findIndex((c) => c.key === "ct_inference");
    const [inference] = framework.competencies.splice(inferenceAt, 1);
    await score(t, scholar.id);
    const before = await currentByKey(t);
    expect(before.has("ct_inference")).toBe(false);

    framework.competencies.splice(inferenceAt, 0, inference);
    framework.version += 1;
    createModel.mockClear();
    const result = await score(t, scholar.id);
    expect(result).toMatchObject({ status: "scored", calls: 1, kept: 9 });
    const ask = callsTo("record_task_fit")[0][0].messages[0].content;
    expect(ask).toContain("- ct_inference (");
    expect(ask).not.toContain("- ideas (");
    const after = await currentByKey(t);
    expect(after.get("ct_inference")).toMatchObject({ status: "no_data" });
    for (const [key, row] of before) expect(after.get(key)?._id).toBe(row._id);
  });

  test("force re-places without re-judging fit", async () => {
    const { t, scholar } = await setup();
    await score(t, scholar.id);
    createModel.mockClear();
    const result = await score(t, scholar.id, true);
    expect(result).toMatchObject({ status: "scored", calls: 3, fitQuestions: 0, kept: 0 });
    expect(callsTo("record_task_fit")).toHaveLength(0);
    expect(callsTo("record_placement")).toHaveLength(3);
  });

  test("a fit-rubric edit to one competency re-judges only that competency", async () => {
    const { t, scholar } = await setup();
    await score(t, scholar.id);
    const voice = framework.competencies.find((c) => c.key === "voice") as { fitGuidance?: string };
    voice.fitGuidance = "Look for the writer's own personality on the page.";
    framework.version += 1;
    createModel.mockClear();

    const result = await score(t, scholar.id);
    // Three open questions (voice × three pieces), no placement: nothing fits voice before or after.
    expect(result).toMatchObject({ status: "scored", calls: 1, fitQuestions: 3, kept: 10 });
    const ask = callsTo("record_task_fit")[0][0].messages[0].content;
    expect(ask).toContain("- voice (");
    expect(ask).not.toContain("- ideas (");
  });

  test("rows scored before verdicts were stored seed them, so the first pass reshuffles nothing", async () => {
    const { t, scholar } = await setup();
    const evidence = await t.run((ctx) =>
      ctx.runQuery(internal.competencyEvidence.gather, { scholarId: scholar.id, nowMs: Date.now() }),
    );
    const pieces = evidence!.pieces.map((p) => ({ kind: p.kind, refId: p.refId, title: p.title, date: p.date }));
    // A legacy pass: no rubric or content hashes, an older framework version.
    await t.run((ctx) =>
      ctx.runMutation(internal.competencyScores.recordPass, {
        scholarId: scholar.id,
        framework: "humanities",
        frameworkVersion: framework.version - 1,
        evidenceHash: "legacy",
        scoredAt: Date.now() + 1000,
        rows: scoredCompetencies(HUMANITIES).map((c) => ({
          competency: c.key,
          status: c.key === "ideas" ? ("level" as const) : ("no_data" as const),
          ...(c.key === "ideas" ? { level: 4.5 } : { noDataReason: "too_few_pieces" as const }),
          strengths: [],
          weaknesses: [],
          notElicited: [],
          pieces: c.key === "ideas" ? pieces : [],
          model: "claude-test",
        })),
      }),
    );

    const result = await score(t, scholar.id);
    expect(result).toMatchObject({ status: "scored", calls: 0, kept: 10, levels: { ideas: 4.5 } });
    const verdicts = await t.run((ctx) => ctx.db.query("competencyFitVerdicts").collect());
    expect(verdicts).toHaveLength(3);
    expect(verdicts.every((d) => d.verdicts.every((v) => v.source === "seeded" || !v.fit))).toBe(true);
    expect((await currentByKey(t)).get("ideas")?.rubricHash).toBeDefined();
  });
});

describe("rejudgeFit", () => {
  test("asks about every piece afresh and re-places only what the new verdicts changed", async () => {
    const { t, scholar } = await setup();
    await score(t, scholar.id);
    const ideasBefore = (await currentByKey(t)).get("ideas");
    createModel.mockClear();

    const same = await t.action(internal.competencyScoring.scoreScholar, { scholarId: scholar.id, rejudgeFit: true });
    // Every piece is a question for every competency it may speak to.
    expect(same).toMatchObject({ status: "scored", calls: 1, kept: 10 });
    expect((same as { fitQuestions: number }).fitQuestions).toBeGreaterThanOrEqual(3 * 9);
    expect((await currentByKey(t)).get("ideas")?._id).toBe(ideasBefore?._id);

    // A verdict that flips on the re-ask re-places that competency alone.
    createModel.mockClear();
    let fitCall = 0;
    createModel.mockImplementation(async (params: Params) => {
      if (params.tools[0].name !== "record_task_fit") {
        return toolReply("record_placement", { level: 6, low: 5.5, high: 6.5, strengths: [], weaknesses: [], rationale: "r" });
      }
      fitCall += 1;
      const ids = [...params.messages[0].content.matchAll(/^## (\w+) —/gm)].map((m) => m[1]);
      return toolReply("record_task_fit", {
        competencies: scoredCompetencies(HUMANITIES).map((c) => ({
          key: c.key,
          fitPieceIds: c.key === "ideas" || c.key === "voice" ? ids : [],
          notFitPieceIds: c.key === "ideas" || c.key === "voice" ? [] : ids,
          notElicited: [],
        })),
      });
    });
    const flipped = await t.action(internal.competencyScoring.scoreScholar, { scholarId: scholar.id, rejudgeFit: true });
    expect(fitCall).toBe(1);
    expect(flipped).toMatchObject({ status: "scored", calls: 4, kept: 9, levels: { ideas: 4, voice: 6 } });
  });
});

describe("unanswered fit questions", () => {
  test("a competency with nothing sorted yet still names the pieces to sort", () => {
    const ideas = framework.competencies.find((c) => c.key === "ideas")!;
    const piece = {
      id: "W1",
      kind: "writing" as const,
      refId: "r1",
      title: "Turtles",
      date: 0,
      text: essay(),
      contentLength: 100,
    };
    const message = buildFitUserMessage(HUMANITIES, [piece], [{ competency: ideas, open: ["W1"], fit: [], notFit: [] }]);
    expect(message).toContain("Still to sort: W1.");
  });

  test("a reply that leaves a competency out holds its row and stores no verdict for it", async () => {
    const { t, scholar } = await setup();
    await score(t, scholar.id);
    const before = await currentByKey(t);
    const verdictsBefore = await t.run((ctx) => ctx.db.query("competencyFitVerdicts").collect());
    createModel.mockReset();
    createModel.mockImplementation(async (params: Params) => {
      const ids = [...params.messages[0].content.matchAll(/^## (\w+) —/gm)].map((m) => m[1]);
      return toolReply("record_task_fit", {
        competencies: scoredCompetencies(HUMANITIES)
          .filter((c) => c.key !== "ideas")
          .map((c) => ({ key: c.key, fitPieceIds: [], notFitPieceIds: ids, notElicited: [] })),
      });
    });

    const result = await t.action(internal.competencyScoring.scoreScholar, { scholarId: scholar.id, rejudgeFit: true });
    // First round and one retry, then the three ideas questions stay open.
    expect(result).toMatchObject({ status: "scored", calls: 2, unanswered: 3, held: 1, levels: { ideas: 4 } });
    const after = await currentByKey(t);
    expect(after.get("ideas")).toMatchObject({ _id: before.get("ideas")!._id, level: 4, pieceCount: 3 });
    // The old ideas verdicts survive; nothing unanswered was written as "not fit".
    const ideasVerdicts = (await t.run((ctx) => ctx.db.query("competencyFitVerdicts").collect())).flatMap((d) =>
      d.verdicts.filter((v) => v.competency === "ideas"),
    );
    expect(ideasVerdicts).toHaveLength(3);
    expect(ideasVerdicts.every((v) => v.fit)).toBe(true);
    expect(verdictsBefore).toHaveLength(3);
    // The pass is not complete, so the next one asks again instead of skipping.
    createModel.mockReset();
    fakeModel();
    expect(await score(t, scholar.id)).toMatchObject({ status: "scored", fitQuestions: 0, unanswered: 0 });
  });

  test("a reply cut off at max_tokens is never read as an answer", async () => {
    const { t, scholar } = await setup();
    await score(t, scholar.id);
    const before = await allRows(t);
    createModel.mockReset();
    createModel.mockImplementation(async () => ({
      ...toolReply("record_task_fit", { competencies: [] }),
      stop_reason: "max_tokens",
    }));
    const result = await t.action(internal.competencyScoring.scoreScholar, { scholarId: scholar.id, rejudgeFit: true });
    expect(result).toMatchObject({ status: "failed", reason: "fit check failed" });
    const after = await allRows(t);
    expect(after.map((r) => [r._id, r.isSuperseded, r.level])).toEqual(before.map((r) => [r._id, r.isSuperseded, r.level]));
  });

  test("small batches still put every question to the model exactly once", async () => {
    const { t, scholar } = await setup();
    const result = await t.action(internal.competencyScoring.scoreScholar, { scholarId: scholar.id, fitBatchSize: 5 });
    const fitCalls = callsTo("record_task_fit");
    const asked = fitCalls.flatMap(([p]) =>
      [...p.messages[0].content.matchAll(/^- (\w+) \([\s\S]*?Still to sort: ([^.]+)\./gm)].flatMap((m) =>
        m[2].split(", ").map((id) => `${m[1]}:${id}`),
      ),
    );
    const total = (result as { fitQuestions: number }).fitQuestions;
    expect(fitCalls).toHaveLength(Math.ceil(total / 5));
    expect(asked).toHaveLength(total);
    expect(new Set(asked).size).toBe(total);
    expect(result).toMatchObject({ status: "scored", unanswered: 0, levels: { ideas: 4 } });
  });
});
