// The standards tagger (convex/standardsMapper.ts), end to end with the model
// faked: one NGSS pass over every K–8 expectation (lib/ngssTagging.ts), saved
// batch by batch. Math and ELA are no longer tagged. Every person here is made
// up (the makeWorld cast).

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { makeWorld } from "./factories/world";
import { NGSS_TAG_MODEL, NGSS_TAG_TOOL_NAME } from "../lib/ngssTagging";
import "../standardsMapper";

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

const _makeTestConvex = () => convexTest(schema, modules);
type T = ReturnType<typeof _makeTestConvex>;

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "sk-test";
});
afterEach(() => {
  createModel.mockReset();
  delete process.env.ANTHROPIC_API_KEY;
});

const usage = { input_tokens: 10, output_tokens: 10 };
const toolReply = (input: unknown, stop_reason = "tool_use") => ({
  content: [{ type: "tool_use", id: "tu_1", name: NGSS_TAG_TOOL_NAME, input }],
  stop_reason,
  usage,
});
const proseReply = { content: [{ type: "text", text: "Here are the tags." }], stop_reason: "end_turn", usage };

type Req = { model: string; system: { text: string }[]; tools: { name: string }[]; tool_choice: { type: string } };

async function seed(t: T) {
  const world = await makeWorld(t, { schools: 1, scholarsPerSchool: 1, parentsPerSchool: 0, includePlatformAdmin: false });
  const scholarId = world.schools[0].scholars[0].id as Id<"users">;
  return await t.run(async (ctx) => {
    const math = await ctx.db.insert("standardsDocuments", { asnDocumentId: "M", title: "Math", subject: "Mathematics", jurisdiction: "CCSS" });
    const sci = await ctx.db.insert("standardsDocuments", { asnDocumentId: "S", title: "NGSS", subject: "Science", jurisdiction: "NGSS" });
    const std = (documentId: Id<"standardsDocuments">, subject: string, notation: string, gradeLevels: string[]) =>
      ctx.db.insert("standards", { asnId: notation, notation, description: `About ${notation}`, gradeLevels, subject, statementLabel: "Standard", isLeaf: true, documentId });
    await std(math, "Mathematics", "3.NF.1", ["3"]);
    const ids = {
      habitats: await std(sci, "Science", "3-LS4-3", ["3"]),
      cycling: await std(sci, "Science", "MS-LS2-3", ["6", "7", "8"]),
    };
    return { scholarId, ids };
  });
}

async function notes(t: T, scholarId: Id<"users">, n: number) {
  return await t.run(async (ctx) => {
    const ids: Id<"masteryObservations">[] = [];
    for (let i = 0; i < n; i++) {
      ids.push(
        await ctx.db.insert("masteryObservations", {
          scholarId, conceptLabel: `Note ${i}`, domain: "Biology", observedAt: 1, transcriptExcerpt: "…", masteryLevel: 2,
          confidenceScore: 0.8, evidenceSummary: `Said thing ${i}.`, evidenceType: "direct_demonstration",
          attemptContext: "session", studentInitiated: false, isSuperseded: false,
        }),
      );
    }
    return ids;
  });
}

// null = the field is missing (never read); t.run can't return undefined.
const standardIdsOf = (t: T, ids: Id<"masteryObservations">[]) =>
  t.run(async (ctx) => Promise.all(ids.map(async (id) => (await ctx.db.get(id))?.standardIds ?? null)));

describe("mapToStandards", () => {
  test("tags science only, and stores an empty list for a note it read and found nothing in", async () => {
    const t = convexTest(schema, modules);
    const { scholarId, ids } = await seed(t);
    const [a, b, c, d] = await notes(t, scholarId, 4);
    const calls: Req[] = [];
    createModel.mockImplementation(async (req: Req) => {
      calls.push(req);
      return toolReply({
        notes: [
          { noteId: a, tags: [{ code: "MS-LS2-3", evidence: "decomposers return matter" }, { code: "3.NF.1", evidence: "fractions" }] },
          { noteId: b, tags: [{ code: "3-LS4-3", evidence: "" }] },
          // c is left out of the reply: it stays unread, so a backfill retries it.
          // d's only tag isn't imported yet: unread too, so a later backfill can store it.
          { noteId: d, tags: [{ code: "K-2-ETS1-1", evidence: "tested which ramp worked" }] },
        ],
      });
    });

    await t.action(internal.standardsMapper.mapToStandards, { scholarId, observationIds: [a, b, c, d] });

    expect(calls).toHaveLength(1);
    expect(calls[0].model).toBe(NGSS_TAG_MODEL);
    expect(calls[0].tool_choice).toEqual({ type: "auto" });
    expect(calls[0].system[0].text).toContain("3-LS4-3");
    expect(calls[0].system[0].text).not.toContain("3.NF.1");
    expect(await standardIdsOf(t, [a, b, c, d])).toEqual([[ids.cycling], [], null, null]);

    const page = await t.run((ctx) =>
      ctx.runQuery(internal.masteryObservations.notesPageForTagging, { paginationOpts: { numItems: 10, cursor: null } }),
    );
    expect(page.page.filter((o) => !o.read).map((o) => o._id).sort()).toEqual([c, d].sort());
  });

  test("asks again when the model answers in prose, and never reads a cut-off call", async () => {
    const t = convexTest(schema, modules);
    const { scholarId, ids } = await seed(t);
    const [a, b] = await notes(t, scholarId, 2);
    const replies = [proseReply, toolReply({ notes: [{ noteId: a, tags: [{ code: "3-LS4-3", evidence: "fish can live" }] }] })];
    createModel.mockImplementation(async () => replies.shift());

    await t.action(internal.standardsMapper.mapToStandards, { scholarId, observationIds: [a] });
    expect(await standardIdsOf(t, [a])).toEqual([[ids.habitats]]);

    // A call cut off at max_tokens, twice: nothing is written.
    createModel.mockReset();
    createModel.mockImplementation(async () =>
      toolReply({ notes: [{ noteId: b, tags: [{ code: "MS-LS2-3", evidence: "x" }] }] }, "max_tokens"),
    );
    await t.action(internal.standardsMapper.mapToStandards, { scholarId, observationIds: [b] });
    expect(createModel).toHaveBeenCalledTimes(2);
    expect(await standardIdsOf(t, [b])).toEqual([null]);
  });

  test("saves each batch before starting the next, and leaves a failed batch unread", async () => {
    const t = convexTest(schema, modules);
    const { scholarId, ids } = await seed(t);
    const all = await notes(t, scholarId, 16); // two batches of 15 and 1
    let savedBeforeBatch2: unknown = "not read";
    let call = 0;
    createModel.mockImplementation(async () => {
      call++;
      if (call === 1) return toolReply({ notes: [{ noteId: all[0], tags: [{ code: "3-LS4-3", evidence: "fish" }] }] });
      savedBeforeBatch2 = (await standardIdsOf(t, [all[0]]))[0];
      throw new Error("overloaded");
    });

    await t.action(internal.standardsMapper.mapToStandards, { scholarId, observationIds: all });

    expect(savedBeforeBatch2).toEqual([ids.habitats]);
    expect(await standardIdsOf(t, [all[0], all[15]])).toEqual([[ids.habitats], null]);
  });

  test("the backfill walks the whole table page by page, current unread notes only", async () => {
    vi.useFakeTimers(); // hold the scheduled tagging; only what the backfill picks matters here
    try {
      const t = convexTest(schema, modules);
      const { scholarId } = await seed(t);
      // More than one page (300) of unread notes, one read note and one superseded note.
      const unread = await notes(t, scholarId, 301);
      const [read, superseded] = await notes(t, scholarId, 2);
      await t.run(async (ctx) => {
        await ctx.db.patch(read, { standardIds: [] });
        await ctx.db.patch(superseded, { isSuperseded: true });
      });

      expect(await t.action(internal.standardsMapper.backfillAll, {})).toEqual({ scholars: 1, observations: 301 });
      const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      const picked = scheduled.flatMap((job) => (job.args[0] as { observationIds: string[] }).observationIds);
      expect(picked.sort()).toEqual([...unread].sort());
    } finally {
      vi.useRealTimers();
    }
  });

  test("a re-tag clears every note first, the ones read with nothing in them included", async () => {
    vi.useFakeTimers(); // hold the scheduled re-tag so the cleared state can be read
    try {
      const t = convexTest(schema, modules);
      const { scholarId, ids } = await seed(t);
      const [a, b, c] = await notes(t, scholarId, 3);
      await t.run(async (ctx) => {
        await ctx.db.patch(a, { standardIds: [ids.habitats] });
        await ctx.db.patch(b, { standardIds: [] });
      });

      const result = await t.action(internal.standardsMapper.rebackfillAll, {});

      expect(result).toEqual({ scholars: 1, observations: 3 });
      expect(await standardIdsOf(t, [a, b, c])).toEqual([null, null, null]);
    } finally {
      vi.useRealTimers();
    }
  });
});
