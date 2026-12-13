// Oral communication suggestions from Decibel meter takes: the pure pieces
// (take selection, the filed rule, the pass hash, the reply parser, the strict
// tool's shape) and, in convex-test with Anthropic faked, the pass that
// stores a suggestion for Clarity and Delivery only, never Listening, with no
// call below two takes. The visibility rule: a suggestion reaches the
// teacher's reads, and never the family read or the report rows. Every
// person is made up (the makeWorld cast).

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { makeWorld, type WorldScholar } from "./factories/world";
import { competencyRowsForReport, parentCompetencies } from "../competencyScores";
import {
  MAX_TAKE_CHARS,
  passHash,
  selectTakes,
  takeIsFiled,
  type TakeEvidence,
} from "../lib/competencyEvidence";
import { ORAL_TOOL_NAME, oralTool, parseOralReply } from "../lib/competencyPrompts";
import { HUMANITIES, suggestedCompetencies } from "../../shared/competencyFrameworks";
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

afterEach(() => {
  createModel.mockReset();
  vi.unstubAllEnvs();
});

const PARTS = suggestedCompetencies(HUMANITIES);

function take(over: Partial<TakeEvidence> = {}): TakeEvidence {
  return {
    id: "T1",
    refId: "item1",
    title: "Volcano talk",
    date: 1,
    durationMs: 60_000,
    wordCount: 120,
    fillerCount: 3,
    transcript: "Volcanoes form where plates meet.",
    contentLength: 33,
    ...over,
  };
}

describe("pure pieces", () => {
  test("only Clarity and Delivery are suggested; Listening never is", () => {
    expect(PARTS.map((p) => p.key)).toEqual(["oral_clarity", "oral_delivery"]);
  });

  test("selectTakes keeps the newest first, numbers them and cuts long transcripts", () => {
    const out = selectTakes([
      { refId: "a", title: "Old", date: 1, durationMs: 1, wordCount: 1, fillerCount: 0, transcript: "hi" },
      { refId: "b", title: "New", date: 2, durationMs: 1, wordCount: 1, fillerCount: 0, transcript: "x".repeat(MAX_TAKE_CHARS + 5) },
      { refId: "c", title: "Empty", date: 3, durationMs: 1, wordCount: 0, fillerCount: 0, transcript: "  " },
    ]);
    expect(out.map((t) => [t.id, t.refId])).toEqual([
      ["T1", "b"],
      ["T2", "a"],
    ]);
    expect(out[0]).toMatchObject({ truncated: true, contentLength: MAX_TAKE_CHARS + 5 });
  });

  test("a take is filed by staff, a confirmed match or the meter naming the speaker, never a transcript guess", () => {
    expect(takeIsFiled({ matchStatus: "matched" }, {})).toBe(false);
    expect(takeIsFiled({ matchStatus: "matched" }, { speakerChosenAt: 5 })).toBe(true);
    expect(takeIsFiled({ matchStatus: "confirmed" }, {})).toBe(true);
    expect(takeIsFiled({ matchStatus: "ambiguous", firstFiledAt: 9 }, {})).toBe(true);
  });

  test("below two takes the pass hash is the pieces' alone", () => {
    expect(passHash("abc-1", [take()])).toBe("abc-1");
    const two = passHash("abc-1", [take(), take({ id: "T2", refId: "item2" })]);
    expect(two).not.toBe("abc-1");
    expect(two.startsWith("abc-1+")).toBe(true);
  });

  test("the tool is strict and carries no array bounds strict mode refuses", () => {
    const tool = oralTool(PARTS);
    expect(tool.strict).toBe(true);
    expect(tool.input_schema.required).toEqual(["oral_clarity", "oral_delivery"]);
    expect(JSON.stringify(tool)).not.toMatch(/maxItems|minItems/);
  });

  test("parseOralReply drops points on unknown takes, caps at three, and leaves out a part with none", () => {
    const takes = [take(), take({ id: "T2", refId: "item2" })];
    const point = (takeId: string, n: number) => ({ point: `point ${n}`, takeId, quote: "" });
    const out = parseOralReply(
      {
        oral_clarity: { rating: "in_progress", points: [point("T2", 1), point("T9", 2), point("T1", 3), point("T1", 4), point("T2", 5)] },
        oral_delivery: { rating: "proficient", points: [point("T9", 1)] },
      },
      PARTS,
      takes,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ competency: "oral_clarity", rating: "in_progress", takeRefIds: ["item1", "item2"] });
    expect(out[0].points.map((p) => p.point)).toEqual(["point 1", "point 3", "point 4"]);
    expect(parseOralReply({ oral_clarity: { rating: "excellent", points: [point("T1", 1)] } }, PARTS, takes)).toEqual([]);
    expect(parseOralReply(null, PARTS, takes)).toEqual([]);
  });
});

async function seedTake(t: T, scholar: WorldScholar, title: string, recordedBy: Id<"users">) {
  return await t.run(async (ctx) => {
    const itemId = await ctx.db.insert("portfolioItems", {
      scholarId: scholar.id,
      institutionId: scholar.institutionId,
      title,
      source: "decibel_meter",
      matchStatus: "confirmed",
      processingStatus: "ready",
      extractedText: "Hi everyone. Today I will tell you about canoes. First, um, they were carved from one log. Then they sailed far. That is my talk.",
    });
    await ctx.db.insert("decibelMeterTakes", {
      portfolioItemId: itemId,
      institutionId: scholar.institutionId,
      recordedBy,
      durationMs: 45_000,
      levels: "",
      frameMs: 100,
      roomDbfs: -50,
      thresholdDb: 10,
      transcriptStatus: "ready",
      wordCount: 26,
      fillerCount: 1,
    });
    return itemId;
  });
}

function toolReply(name: string, input: unknown) {
  return {
    content: [{ type: "tool_use", id: "t", name, input }],
    stop_reason: "tool_use",
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

describe("the suggestion pass", () => {
  test("one take makes no call and no row", async () => {
    const t = _make();
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const scholar = world.schools[0].scholars[0];
    await seedTake(t, scholar, "Canoes", world.schools[0].teacher.id);
    const result = await t.action(internal.competencyScoring.scoreScholar, { scholarId: scholar.id });
    expect(result.status).toBe("scored");
    expect(createModel).not.toHaveBeenCalled();
    const rows = await t.run((ctx) => ctx.db.query("competencyScores").collect());
    expect(rows.some((r) => r.status === "suggestion")).toBe(false);
  });

  test("two takes store a suggestion the teacher sees and no family or report read does", async () => {
    const t = _make();
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const school = world.schools[0];
    const scholar = school.scholars[0];
    const first = await seedTake(t, scholar, "Canoes", school.teacher.id);
    const second = await seedTake(t, scholar, "Volcanoes", school.teacher.id);
    createModel.mockImplementation(async (params: { tools: Array<{ name: string }>; messages: Array<{ content: string }> }) => {
      expect(params.tools[0].name).toBe(ORAL_TOOL_NAME);
      expect(params.messages[0].content).toContain("26 words");
      return toolReply(ORAL_TOOL_NAME, {
        oral_clarity: {
          rating: "in_progress",
          points: [
            { point: "Opens with what the talk is about.", takeId: "T1", quote: "Today I will tell you about canoes" },
            { point: "Ends on a clear last line.", takeId: "T2", quote: "That is my talk" },
          ],
        },
        oral_delivery: { rating: "developing", points: [{ point: "Few fillers.", takeId: "T2", quote: "" }] },
      });
    });

    const result = await t.action(internal.competencyScoring.scoreScholar, { scholarId: scholar.id });
    expect(result).toMatchObject({
      status: "scored",
      calls: 1,
      suggestions: { oral_clarity: "in_progress", oral_delivery: "developing" },
    });
    const stored = await t.run((ctx) => ctx.db.query("competencyScores").collect());
    const suggestions = stored.filter((r) => r.status === "suggestion");
    expect(suggestions.map((r) => r.competency).sort()).toEqual(["oral_clarity", "oral_delivery"]);
    // A take is never a writing piece.
    expect(stored.flatMap((r) => r.pieces).filter((p) => p.kind === "scan")).toEqual([]);

    const teacher = await world.as.staffOf(school);
    const read = await teacher.query(api.competencyScores.forScholar, {
      scholarId: scholar.id,
      framework: "humanities",
      asOfMs: Date.now(),
    });
    const clarity = read.rows.find((r) => r.competency === "oral_clarity")!;
    expect(clarity).toMatchObject({ status: "no_data", rating: null });
    expect(clarity.suggestion).toMatchObject({ rating: "in_progress" });
    // Takes are numbered newest first: T1 is the second take recorded.
    expect(clarity.suggestion?.points.map((p) => p.refId)).toEqual([second, first]);
    expect(clarity.suggestion?.pieces.map((p) => p.link)).toEqual([
      { type: "portfolio", itemId: second },
      { type: "portfolio", itemId: first },
    ]);
    expect(read.rows.find((r) => r.competency === "oral_listening")?.suggestion).toBeNull();
    // A suggestion isn't a rating: the parent still reads as unrated.
    expect(read.rows.find((r) => r.competency === "oral_communication")).toMatchObject({
      status: "no_data",
      ratingSummary: { rated: 0, proficient: 0, total: 3 },
    });

    const matrix = await teacher.query(api.competencyScores.forScholars, {
      scholarIds: [scholar.id],
      framework: "humanities",
    });
    expect(matrix.scholars[0].cells.find((c) => c.competency === "oral_delivery")).toMatchObject({
      rating: null,
      suggestedRating: "developing",
    });

    // Neither the family read nor the report rows carry it.
    const family = await t.run(async (ctx) => parentCompetencies(ctx, (await ctx.db.get(scholar.id))!));
    expect(family.areas.find((a) => a.key === "oral_communication")).toBeUndefined();
    expect(JSON.stringify(family)).not.toMatch(/in_progress|Opens with/);
    const report = await t.run((ctx) => competencyRowsForReport(ctx, scholar.id, "humanities"));
    expect(report.every((r) => r.suggestion === null)).toBe(true);
    expect(JSON.stringify(report)).not.toMatch(/Opens with/);

    // Confirming writes a normal rating, which the family then sees.
    await teacher.mutation(api.competencyScores.setRating, {
      scholarId: scholar.id,
      framework: "humanities",
      competency: "oral_clarity",
      rating: "in_progress",
    });
    const after = await t.run(async (ctx) => parentCompetencies(ctx, (await ctx.db.get(scholar.id))!));
    expect(after.areas.find((a) => a.key === "oral_communication")).toEqual({
      key: "oral_communication",
      label: "Oral communication",
      status: "rated",
      parts: [{ key: "oral_clarity", label: "Clarity and organization", rating: "in_progress" }],
    });
  });
});
