"use node";

/**
 * The standards tagger: links a scholar's mastery notes to the NGSS science
 * performance expectations they give evidence about (lib/ngssTagging.ts holds
 * the prompt, tool and parsing, and says how it was measured).
 *
 * Science only, since Dec 2026. A second pass used to tag Common Core math
 * and ELA on Haiku. Scored against 200 hand-checked notes, 45% of its math
 * tags and 16% of its ELA tags were right. No count a teacher or parent reads
 * used them: the math portrait counts standards from the practice engine
 * (lib/practice/standardsShown.ts), and reading and writing come from the
 * competency scorer (competencyEvidence.ts). They did colour the feed's
 * mastery marker and light Sky stars, judged against a standard that was
 * often the wrong one; math and reading notes now show the plain marker an
 * untagged note shows. Science has no other source, so its tags are the
 * record.
 */

import { v } from "convex/values";
import type Anthropic from "@anthropic-ai/sdk";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import { recordAnthropicUsage } from "./usage";
import { cachedSystem } from "./lib/aideStream";
import {
  NGSS_CODE,
  NGSS_TAG_BATCH,
  NGSS_TAG_EFFORT,
  NGSS_TAG_MAX_TOKENS,
  NGSS_TAG_MODEL,
  NGSS_TAG_TOOL,
  NGSS_TAG_TOOL_NAME,
  ngssSystemText,
  ngssUserMessage,
  parseNgssTags,
  type NgssNote,
} from "./lib/ngssTagging";

const ALL_GRADES = ["K", "1", "2", "3", "4", "5", "6", "7", "8"];

/**
 * One NGSS tagging call. Opus 5.5 refuses a forced tool choice, so it is
 * offered the tool and asked once more if it answers in prose. A reply cut off
 * at max_tokens may hold a partial call, so it is never read as an answer.
 * Returns null when neither attempt gave a usable call.
 */
async function callNgssTagger(
  ctx: ActionCtx,
  anthropic: Anthropic,
  institutionId: Id<"institutions"> | null,
  system: ReturnType<typeof cachedSystem>,
  user: string,
): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await anthropic.messages.create({
      model: NGSS_TAG_MODEL,
      max_tokens: NGSS_TAG_MAX_TOKENS,
      output_config: { effort: NGSS_TAG_EFFORT },
      system,
      tools: [NGSS_TAG_TOOL as unknown as Anthropic.Tool],
      tool_choice: { type: "auto" },
      messages: [
        {
          role: "user",
          content: attempt === 0 ? user : `${user}\n\nPlease answer by calling ${NGSS_TAG_TOOL_NAME}.`,
        },
      ],
    } as Anthropic.MessageCreateParamsNonStreaming);
    await recordAnthropicUsage(ctx, {
      source: "standards-mapper",
      model: NGSS_TAG_MODEL,
      usage: response.usage,
      institutionId,
    });
    const block = response.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === "tool_use" && b.name === NGSS_TAG_TOOL_NAME,
    );
    if (block && response.stop_reason !== "max_tokens") return block.input;
    console.warn(
      `[StandardsMapper] no ${NGSS_TAG_TOOL_NAME} call (attempt ${attempt + 1}, stop_reason ${response.stop_reason})`,
    );
  }
  return null;
}

// ─── Main Action ────────────────────────────────────────────────────

export const mapToStandards = internalAction({
  args: {
    scholarId: v.id("users"),
    observationIds: v.array(v.id("masteryObservations")),
  },
  handler: async (ctx, args) => {
    if (args.observationIds.length === 0) return;

    console.log(
      `[StandardsMapper] Starting for ${args.observationIds.length} observations`
    );

    const institutionId = await ctx.runQuery(
      internal.usage.resolveInstitution,
      { userId: args.scholarId, principal: "scholar" },
    );

    // 1. The NGSS expectations in the standards table, every K–8 grade.
    const allLeaves = await ctx.runQuery(
      internal.standardsTree.leafStandardsForMapping,
      { grades: ALL_GRADES }
    );
    const ngssIdByCode = new Map<string, Id<"standards">>();
    for (const s of allLeaves) {
      if (NGSS_CODE.test(s.notation)) ngssIdByCode.set(s.notation, s.id as Id<"standards">);
    }
    if (ngssIdByCode.size === 0) {
      console.log("[StandardsMapper] No NGSS expectations imported, skipping");
      return;
    }

    // 2. The notes to tag
    const notes: NgssNote[] = [];
    for (const obsId of args.observationIds) {
      const obs = await ctx.runQuery(
        internal.masteryObservations.getById,
        { observationId: obsId }
      );
      if (obs) {
        notes.push({
          id: obs._id,
          conceptLabel: obs.conceptLabel,
          domain: obs.domain,
          masteryLevel: obs.masteryLevel,
          evidenceSummary: obs.evidenceSummary,
        });
      }
    }
    if (notes.length === 0) {
      console.log("[StandardsMapper] No valid observations found, skipping");
      return;
    }

    const { default: AnthropicClient } = await import("@anthropic-ai/sdk");
    const anthropic = new AnthropicClient();
    // Identical for every batch and every scholar, so it caches school-wide.
    const system = cachedSystem(ngssSystemText());

    // 3. Tag and save 15 notes at a time. Saving each batch as it finishes
    // keeps a long backfill's work if the action runs out of time. Every note
    // the model answered for is patched, an empty list included, so "read and
    // found nothing" is stored apart from "never read". A failed batch is left
    // as it was, and a later backfill (backfillAll picks up notes that were
    // never read) retries it.
    const totalBatches = Math.ceil(notes.length / NGSS_TAG_BATCH);
    let totalTagged = 0;
    let totalRead = 0;
    let failedBatches = 0;

    for (let batchStart = 0; batchStart < notes.length; batchStart += NGSS_TAG_BATCH) {
      const batch = notes.slice(batchStart, batchStart + NGSS_TAG_BATCH);
      const batchNum = Math.floor(batchStart / NGSS_TAG_BATCH) + 1;
      const askedIds = new Set(batch.map((o) => o.id));

      let input: unknown = null;
      try {
        input = await callNgssTagger(ctx, anthropic, institutionId, system, ngssUserMessage(batch));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[StandardsMapper] NGSS pass FAILED for batch ${batchNum}/${totalBatches}: ${message}`);
      }
      if (input === null) {
        failedBatches++;
        console.warn(`[StandardsMapper] Batch ${batchNum} left unmapped so a backfill retries it`);
        continue;
      }

      for (const [observationId, codes] of parseNgssTags(input, askedIds)) {
        const standardIds: Id<"standards">[] = [];
        for (const code of codes) {
          const stdId = ngssIdByCode.get(code);
          // The K-2 and 3-5 engineering expectations aren't imported yet.
          if (stdId) standardIds.push(stdId);
          else console.warn(`[StandardsMapper] NGSS ${code} isn't in the standards table — skipping`);
        }
        // Every tag was one we can't store yet: leave the note unread, so a
        // backfill after the import tags it, instead of recording "nothing".
        if (codes.length > 0 && standardIds.length === 0) continue;
        try {
          await ctx.runMutation(internal.masteryObservations.patchStandardIds, {
            observationId: observationId as Id<"masteryObservations">,
            standardIds,
          });
          totalRead++;
          if (standardIds.length > 0) totalTagged++;
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`[StandardsMapper] Failed to patch ${observationId}: ${message}`);
        }
      }
    }

    console.log(
      `[StandardsMapper] Done — ${totalTagged} of ${notes.length} observations tagged, ${totalRead} read` +
        (failedBatches > 0 ? `, ${failedBatches} batch(es) left unmapped` : "")
    );
  },
});

// ─── Backfill Action ────────────────────────────────────────────────

/**
 * Most notes one mapper action takes. A batch of 15 is one Opus call (about
 * 10–15 seconds), so 150 notes stays well inside Convex's 10-minute action
 * limit; a scholar with more gets several actions.
 */
const BACKFILL_CHUNK = 150;

/** Notes per page when the backfill and re-tag walk the table. */
const TAGGING_PAGE = 300;

type TaggingRow = { _id: Id<"masteryObservations">; scholarId: Id<"users">; read: boolean };

/** Every current note, page by page (masteryObservations.notesPageForTagging). */
async function currentNotesForTagging(ctx: ActionCtx): Promise<TaggingRow[]> {
  const rows: TaggingRow[] = [];
  let cursor: string | null = null;
  for (;;) {
    const result: { page: TaggingRow[]; isDone: boolean; continueCursor: string } = await ctx.runQuery(
      internal.masteryObservations.notesPageForTagging,
      { paginationOpts: { numItems: TAGGING_PAGE, cursor } },
    );
    rows.push(...result.page);
    if (result.isDone) return rows;
    cursor = result.continueCursor;
  }
}

async function scheduleMapping(
  ctx: ActionCtx,
  rows: Array<{ _id: Id<"masteryObservations">; scholarId: Id<"users"> }>,
  label: string,
): Promise<number> {
  const byScholar = new Map<string, Id<"masteryObservations">[]>();
  for (const obs of rows) {
    const key = obs.scholarId as string;
    if (!byScholar.has(key)) byScholar.set(key, []);
    byScholar.get(key)!.push(obs._id);
  }
  // Separate actions (parallel, each inside the time limit), staggered by 2s
  // to avoid rate limiting.
  let delay = 0;
  for (const [scholarId, obsIds] of Array.from(byScholar.entries())) {
    for (let i = 0; i < obsIds.length; i += BACKFILL_CHUNK) {
      const chunk = obsIds.slice(i, i + BACKFILL_CHUNK);
      console.log(`[${label}] Scheduling scholar ${scholarId} (${chunk.length} observations) at +${delay}ms`);
      await ctx.scheduler.runAfter(delay, internal.standardsMapper.mapToStandards, {
        scholarId: scholarId as Id<"users">,
        observationIds: chunk,
      });
      delay += 2000;
    }
  }
  console.log(`[${label}] All ${byScholar.size} scholars scheduled`);
  return byScholar.size;
}

/**
 * Backfill: find every current observation the tagger never read and
 * schedule the mapper for each scholar independently (avoids action timeout).
 * Callable from CLI:
 *   npx convex run standardsMapper:backfillAll
 */
export const backfillAll = internalAction({
  args: {},
  handler: async (ctx): Promise<{ scholars: number; observations: number }> => {
    const unmapped = (await currentNotesForTagging(ctx)).filter((note) => !note.read);

    if (unmapped.length === 0) {
      console.log("[Backfill] No unmapped observations found");
      return { scholars: 0, observations: 0 };
    }

    console.log(
      `[Backfill] Found ${unmapped.length} unmapped observations`
    );

    const scholars = await scheduleMapping(ctx, unmapped, "Backfill");
    return { scholars, observations: unmapped.length };
  },
});

/**
 * Re-backfill: clear all existing standardIds and re-map everything.
 * Use when the mapper prompt has been improved.
 *   npx convex run standardsMapper:rebackfillAll
 */
export const rebackfillAll = internalAction({
  args: {},
  handler: async (ctx): Promise<{ scholars: number; observations: number }> => {
    const allCurrent = await currentNotesForTagging(ctx);

    console.log(`[Rebackfill] Found ${allCurrent.length} current observations`);

    // Clear existing standardIds, a page at a time.
    const read = allCurrent.filter((obs) => obs.read).map((obs) => obs._id);
    for (let i = 0; i < read.length; i += TAGGING_PAGE) {
      await ctx.runMutation(internal.masteryObservations.clearStandardIds, {
        observationIds: read.slice(i, i + TAGGING_PAGE),
      });
    }
    const cleared = read.length;
    console.log(`[Rebackfill] Cleared standardIds on ${cleared} observations`);

    const scholars = await scheduleMapping(ctx, allCurrent, "Rebackfill");
    return { scholars, observations: allCurrent.length };
  },
});
