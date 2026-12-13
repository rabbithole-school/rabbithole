/**
 * A scholar's "new words": the uncommon real words they used in their own
 * Rabbithole messages, one stored row per (scholar, word) at its first use.
 * The rule for what counts is lib/newWords.ts; this file keeps the record
 * current and reads it back.
 *
 * Ingest is incremental and idempotent. A daily cron fans out one
 * `ingestScholar` per scholar; each reads only messages newer than the
 * scholar's cursor, session by session in small batches (assistant replies in
 * the same sessions are long, so the read goes through the user-role index
 * and never loads them), and advances the cursor only once every session has been read.
 * The first run for a scholar is the backfill.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { effectiveInstitutionTimeZone } from "./lib/institutionTime";
import { dayKeyForTimezone } from "../shared/institutionDay";
import { isSyntheticStartMessage } from "../lib/readingTrend";
import { isTypedScholarText } from "./lib/inputModality";
import {
  isBlockedNewWord,
  looksKeyboardDictated,
  looksStaffTyped,
  qualifyingWords,
  selectNewWordHighlights,
  type NewWordHighlights,
} from "../lib/newWords";
import { ROLES } from "./lib/roles";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Words from a scholar's first four weeks of writing are words they already
 *  had when they arrived, not growth. */
export const NEW_WORDS_BASELINE_DAYS = 28;
/** Fewer than this many after the baseline and the record is too thin to show. */
export const MIN_NEW_WORDS_TO_SHOW = 5;

// The run reads messages up to a minute before it started, so a message whose
// insert committed just after the read cannot fall behind the cursor.
const INGEST_LAG_MS = 60 * 1000;
const SESSION_PAGE_SIZE = 50;
const MESSAGE_BATCH_SIZE = 100;
// An action has a 10-minute limit; hand off to a fresh one well before it.
const ACTION_BUDGET_MS = 4 * 60 * 1000;
const SCHOLAR_FANOUT_PAGE = 200;
const SCHOLAR_FANOUT_SPACING_MS = 1500;
// Bounds the count read; a term of a very prolific writer stays far below it.
const MAX_ROWS_COUNTED = 4000;

/** Whether a message is the scholar's own language. Spoken and typed turns
 *  both count (dictation gets full credit); read-aloud turns are someone
 *  else's sentence, app turns are button presses, and staff typing in the
 *  scholar's session is not the scholar. Notebook entries are skipped: they
 *  are inserted without moving `sessions.lastMessageAt`, so the incremental
 *  pass would miss them, and their text carries a "[Notebook …]" prefix. A
 *  message with a safety flag is skipped entirely, so none of its sentences is
 *  ever stored. */
export function isCountedScholarMessage(message: Doc<"messages">): boolean {
  if (message.role !== "user") return false;
  if (!message.content.trim() || isSyntheticStartMessage(message.content)) return false;
  if (message.readAloudOf !== undefined) return false;
  if (message.inputModality === "app") return false;
  if (message.byStaff) return false;
  if (message.notebookEntry !== undefined) return false;
  if (message.flagged) return false;
  return true;
}

// ── Ingest ───────────────────────────────────────────────────────────────

export const getIngestState = internalQuery({
  args: { scholarId: v.id("users") },
  returns: v.union(
    v.null(),
    v.object({
      ingestedThrough: v.number(),
      firstWritingAt: v.optional(v.number()),
    }),
  ),
  handler: async (ctx, { scholarId }) => {
    const row = await ctx.db
      .query("scholarNewWordsIngest")
      .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
      .unique();
    if (!row) return null;
    return { ingestedThrough: row.ingestedThrough, firstWritingAt: row.firstWritingAt };
  },
});

/** One page of the scholar's sessions that may hold unread messages. With no
 *  cursor yet (the backfill) that is every session; afterwards, only sessions
 *  with a message since the cursor. */
export const listSessionPage = internalQuery({
  args: {
    scholarId: v.id("users"),
    after: v.union(v.number(), v.null()),
    pageCursor: v.union(v.string(), v.null()),
  },
  returns: v.object({
    sessionIds: v.array(v.id("sessions")),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, { scholarId, after, pageCursor }) => {
    const query =
      after === null
        ? ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("userId", scholarId))
        : ctx.db
            .query("sessions")
            .withIndex("by_user_last_message", (q) =>
              q.eq("userId", scholarId).gt("lastMessageAt", after - INGEST_LAG_MS),
            );
    // With a cursor, look back INGEST_LAG_MS before it: a message can be
    // stamped a few milliseconds after its session's `lastMessageAt`, and that
    // session must not fall behind the cursor. Re-reading is idempotent.
    const page = await query.paginate({ numItems: SESSION_PAGE_SIZE, cursor: pageCursor });
    return {
      sessionIds: page.page.map((session) => session._id),
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

/** Reads up to one batch of a session's messages in (after, through] and
 *  records first uses. Safe to repeat and to race: the by_scholar_word check
 *  and the insert share one transaction, and a row only ever moves earlier. */
export const ingestSessionBatch = internalMutation({
  args: {
    scholarId: v.id("users"),
    sessionId: v.id("sessions"),
    after: v.number(),
    through: v.number(),
  },
  returns: v.object({
    lastSeen: v.union(v.number(), v.null()),
    done: v.boolean(),
    earliestCounted: v.union(v.number(), v.null()),
    inserted: v.number(),
  }),
  handler: async (ctx, { scholarId, sessionId, after, through }) => {
    const session = await ctx.db.get(sessionId);
    if (!session || session.userId !== scholarId) {
      return { lastSeen: null, done: true, earliestCounted: null, inserted: 0 };
    }
    const messages = await ctx.db
      .query("messages")
      // by_session_role skips the tutor's long replies without reading them.
      .withIndex("by_session_role", (q) =>
        q
          .eq("sessionId", sessionId)
          .eq("role", "user")
          .gt("_creationTime", after)
          .lte("_creationTime", through),
      )
      .order("asc")
      .take(MESSAGE_BATCH_SIZE);

    // The scholar's own name never counts as a new word, and a message that
    // names them reads as an adult typing in their session.
    const scholar = await ctx.db.get(scholarId);
    const ownName = new Set(
      (scholar?.name ?? "").toLowerCase().split(/[^a-z]+/).filter((part) => part.length > 0),
    );
    const firstName = (scholar?.name ?? "").trim().split(/\s+/)[0];
    let earliestCounted: number | null = null;
    let inserted = 0;
    for (const message of messages) {
      if (!isCountedScholarMessage(message)) continue;
      if (looksStaffTyped(message.content, firstName)) continue;
      earliestCounted ??= message._creationTime;
      try {
        inserted += await recordFirstUses(ctx, scholarId, sessionId, message, ownName);
      } catch (error) {
        // One bad message must not stall this scholar's cursor forever: log
        // ids only (never the content) and move on.
        console.error("scholarNewWords: skipped a message that failed to ingest", {
          scholarId,
          messageId: message._id,
          errorName: error instanceof Error ? error.name : typeof error,
        });
      }
    }
    return {
      lastSeen: messages.at(-1)?._creationTime ?? null,
      done: messages.length < MESSAGE_BATCH_SIZE,
      earliestCounted,
      inserted,
    };
  },
});

/** Records the new words in one message; returns how many rows it inserted. */
async function recordFirstUses(
  ctx: MutationCtx,
  scholarId: Id<"users">,
  sessionId: Id<"sessions">,
  message: Doc<"messages">,
  ownName: ReadonlySet<string>,
): Promise<number> {
  let inserted = 0;
  // Dictated, whether through Rabbithole's microphone or the iPad keyboard's
  // (which arrives marked typed): speech-to-text may have misheard it.
  const spoken = !isTypedScholarText(message) || looksKeyboardDictated(message.content);
  for (const found of qualifyingWords(message.content, ownName)) {
    const existing = await ctx.db
      .query("scholarNewWords")
      .withIndex("by_scholar_word", (q) =>
        q.eq("scholarId", scholarId).eq("word", found.word),
      )
      .unique();
    if (!existing) {
      await ctx.db.insert("scholarNewWords", {
        scholarId,
        word: found.word,
        tier: found.tier,
        firstUsedAt: message._creationTime,
        sentence: found.sentence,
        sessionId,
        ...(spoken ? { spoken: true } : {}),
      });
      inserted += 1;
    } else if (existing.firstUsedAt > message._creationTime) {
      // Sessions are read in index order, not time order, so the backfill
      // can meet a later use first. Keep the true first use.
      await ctx.db.patch(existing._id, {
        tier: found.tier,
        firstUsedAt: message._creationTime,
        sentence: found.sentence,
        sessionId,
        spoken: spoken ? true : undefined,
      });
    }
  }
  return inserted;
}

export const finishIngest = internalMutation({
  args: {
    scholarId: v.id("users"),
    through: v.number(),
    earliestCounted: v.union(v.number(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, { scholarId, through, earliestCounted }) => {
    const row = await ctx.db
      .query("scholarNewWordsIngest")
      .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
      .unique();
    const firstWritingAt =
      earliestCounted === null
        ? row?.firstWritingAt
        : Math.min(row?.firstWritingAt ?? earliestCounted, earliestCounted);
    if (!row) {
      await ctx.db.insert("scholarNewWordsIngest", { scholarId, ingestedThrough: through, firstWritingAt });
      return null;
    }
    await ctx.db.patch(row._id, {
      ingestedThrough: Math.max(row.ingestedThrough, through),
      firstWritingAt,
    });
    return null;
  },
});

const resumeValidator = v.object({
  through: v.number(),
  after: v.union(v.number(), v.null()),
  pageCursor: v.union(v.string(), v.null()),
  earliestCounted: v.union(v.number(), v.null()),
});

/** Catch one scholar up. A run that nears the action time limit schedules a
 *  continuation from the session page it was on (re-reading that page is
 *  harmless), so the cursor moves only after a complete pass. */
export const ingestScholar = internalAction({
  args: {
    scholarId: v.id("users"),
    resume: v.optional(resumeValidator),
    // Read up to this instant instead of a minute ago. For tests, whose
    // message timestamps are the real clock, and for a deliberate manual rerun.
    throughMs: v.optional(v.number()),
  },
  returns: v.object({ inserted: v.number(), finished: v.boolean() }),
  handler: async (ctx, { scholarId, resume, throughMs }) => {
    const startedAt = Date.now();
    let state = resume;
    if (!state) {
      const ingest = await ctx.runQuery(internal.scholarNewWords.getIngestState, { scholarId });
      const through = throughMs ?? startedAt - INGEST_LAG_MS;
      if (ingest && through <= ingest.ingestedThrough) return { inserted: 0, finished: true };
      state = {
        through,
        after: ingest?.ingestedThrough ?? null,
        pageCursor: null,
        earliestCounted: null,
      };
    }

    let inserted = 0;
    let { pageCursor, earliestCounted } = state;
    for (;;) {
      if (Date.now() - startedAt > ACTION_BUDGET_MS) {
        await ctx.scheduler.runAfter(0, internal.scholarNewWords.ingestScholar, {
          scholarId,
          resume: { ...state, pageCursor, earliestCounted },
        });
        return { inserted, finished: false };
      }
      const page = await ctx.runQuery(internal.scholarNewWords.listSessionPage, {
        scholarId,
        after: state.after,
        pageCursor,
      });
      for (const sessionId of page.sessionIds) {
        let after = state.after ?? 0;
        for (;;) {
          const batch = await ctx.runMutation(internal.scholarNewWords.ingestSessionBatch, {
            scholarId,
            sessionId,
            after,
            through: state.through,
          });
          inserted += batch.inserted;
          if (batch.earliestCounted !== null) {
            earliestCounted = Math.min(earliestCounted ?? batch.earliestCounted, batch.earliestCounted);
          }
          if (batch.done || batch.lastSeen === null) break;
          after = batch.lastSeen;
        }
      }
      if (page.isDone) break;
      pageCursor = page.continueCursor;
    }

    await ctx.runMutation(internal.scholarNewWords.finishIngest, {
      scholarId,
      through: state.through,
      earliestCounted,
    });
    return { inserted, finished: true };
  },
});

/** The daily fan-out: one spaced-out ingest per scholar, a page of scholars
 *  per transaction. */
export const ingestAllScholars = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.null(),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db
      .query("users")
      .withIndex("by_role", (q) => q.eq("role", ROLES.SCHOLAR))
      .paginate({ numItems: SCHOLAR_FANOUT_PAGE, cursor: cursor ?? null });
    for (const [i, scholar] of page.page.entries()) {
      await ctx.scheduler.runAfter(
        i * SCHOLAR_FANOUT_SPACING_MS,
        internal.scholarNewWords.ingestScholar,
        { scholarId: scholar._id },
      );
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(
        page.page.length * SCHOLAR_FANOUT_SPACING_MS,
        internal.scholarNewWords.ingestAllScholars,
        { cursor: page.continueCursor },
      );
    }
    return null;
  },
});

const REBUILD_PAGE_SIZE = 300;

/**
 * Rebuild every scholar's new-words record from scratch, for when the rule in
 * lib/newWords.ts changes: delete every `scholarNewWords` row, then every
 * `scholarNewWordsIngest` cursor, a page per transaction, then schedule the
 * fan-out, whose first run per scholar is a full backfill.
 *
 *   npx convex run scholarNewWords:rebuildAll '{}'
 *
 * Safe to run twice, even concurrently: each page deletes whatever rows are
 * left, and the ingest it ends with is idempotent. The parent tab shows "Just
 * getting started" for a scholar until their backfill finishes.
 */
export const rebuildAll = internalMutation({
  args: {
    phase: v.optional(v.union(v.literal("words"), v.literal("ingest"))),
  },
  returns: v.null(),
  handler: async (ctx, { phase = "words" }) => {
    // Deleted rows leave the table, so each page is simply the next few
    // hundred left; no pagination cursor is needed.
    const page =
      phase === "words"
        ? await ctx.db.query("scholarNewWords").take(REBUILD_PAGE_SIZE)
        : await ctx.db.query("scholarNewWordsIngest").take(REBUILD_PAGE_SIZE);
    for (const row of page) await ctx.db.delete(row._id);
    if (page.length === REBUILD_PAGE_SIZE) {
      await ctx.scheduler.runAfter(0, internal.scholarNewWords.rebuildAll, { phase });
    } else if (phase === "words") {
      await ctx.scheduler.runAfter(0, internal.scholarNewWords.rebuildAll, { phase: "ingest" });
    } else {
      await ctx.scheduler.runAfter(0, internal.scholarNewWords.ingestAllScholars, {});
    }
    return null;
  },
});

// ── Reads ────────────────────────────────────────────────────────────────

type Db = QueryCtx["db"];

/** Where "new" starts: the window start, or four weeks after the scholar's
 *  first writing, whichever is later. Null when nothing has been ingested. */
async function newWordsBaseline(
  db: Db,
  scholarId: Id<"users">,
  windowStartMs: number,
): Promise<number | null> {
  const ingest = await db
    .query("scholarNewWordsIngest")
    .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
    .unique();
  if (!ingest || ingest.firstWritingAt === undefined) return null;
  return Math.max(windowStartMs, ingest.firstWritingAt + NEW_WORDS_BASELINE_DAYS * DAY_MS);
}

export type NewWordsSummary = {
  count: number;
  sinceMs: number;
} & NewWordHighlights;

/**
 * The parent tab's new-words summary, or null for "Just getting started" (no
 * ingest yet, the baseline still ahead, or fewer than five words after it).
 *
 * Tenancy: the caller must already have authorized reading this scholar
 * (guardian or staff gate). This helper does no access check of its own.
 * Pass the scholar's institution time zone so featured words spread across
 * that school's days.
 */
export async function newWordsForScholar(
  db: Db,
  scholarId: Id<"users">,
  { windowStartMs, nowMs, timeZone }: { windowStartMs: number; nowMs: number; timeZone?: string },
): Promise<NewWordsSummary | null> {
  const baselineEnd = await newWordsBaseline(db, scholarId, windowStartMs);
  if (baselineEnd === null || baselineEnd > nowMs) return null;
  const stored = await db
    .query("scholarNewWords")
    .withIndex("by_scholar_firstUsedAt", (q) =>
      q.eq("scholarId", scholarId).gte("firstUsedAt", baselineEnd).lte("firstUsedAt", nowMs),
    )
    .take(MAX_ROWS_COUNTED);
  // The ingest never stores a blocked word; this also drops one stored before
  // the word joined the list.
  const rows = stored.filter((row) => !isBlockedNewWord(row.word));
  if (rows.length < MIN_NEW_WORDS_TO_SHOW) return null;
  const zone = effectiveInstitutionTimeZone(timeZone);
  return {
    count: rows.length,
    sinceMs: baselineEnd,
    ...selectNewWordHighlights(rows, (ms) => dayKeyForTimezone(ms, zone)),
  };
}

/** The most recent first uses inside the window, for the teacher profile.
 *  No four-week baseline and no minimum: a teacher sees what the child wrote
 *  in their first weeks too. Same tenancy contract as newWordsForScholar. */
export async function recentNewWordsForScholar(
  db: Db,
  scholarId: Id<"users">,
  { windowStartMs, nowMs, limit }: { windowStartMs: number; nowMs: number; limit: number },
): Promise<Doc<"scholarNewWords">[]> {
  const rows = await db
    .query("scholarNewWords")
    .withIndex("by_scholar_firstUsedAt", (q) =>
      q.eq("scholarId", scholarId).gte("firstUsedAt", windowStartMs).lte("firstUsedAt", nowMs),
    )
    .order("desc")
    // A few spare rows so a word dropped by the blocklist still leaves `limit`.
    .take(limit + 10);
  return rows.filter((row) => !isBlockedNewWord(row.word)).slice(0, limit);
}
