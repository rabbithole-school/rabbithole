/**
 * Reading & writing evidence, as the parent Reading & writing tab and the
 * assistants read it. One module so the tab (`parents.childReadingWriting`)
 * and the aides' `get_scholar_reading_writing` (in-app aide, Slack, MCP) say
 * the same thing:
 *
 * - **Family** (`parentReadingWriting`): the tab's new-words summary — the
 *   count and its since-day, three featured words with their day and spoken
 *   mark, six more. Words and dates only, never the child's sentence: the
 *   portal shows no raw chat (founder's ruling, 2026-11-22).
 * - **Staff** (`staffReadingWriting`): the most recent new words in the same
 *   window, each with the sentence it first appeared in, as the teacher
 *   profile shows them.
 *
 * Tenancy: these helpers do no access check. Every caller authorizes the
 * scholar first (the guardian gate, or a name resolved inside the caller's
 * allowed set); the internal queries below are reached only that way.
 */
import { v } from "convex/values";
import { internalQuery, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { newWordsForScholar, recentNewWordsForScholar } from "./scholarNewWords";
import { readingWritingWindow } from "./lib/readingWritingWindow";
import { dayKeyForTimezone } from "../shared/institutionDay";
import { ROLES } from "./lib/roles";
import { isProgramGuest, isVisitor } from "./lib/enrollmentStanding";
import { parentCompetencies } from "./competencyScores";

/** How many recent words a staff read returns. */
const STAFF_NEW_WORDS_LIMIT = 20;

export type FamilyNewWords = {
  count: number;
  sinceDay: string;
  featured: { word: string; firstUsedDay: string; spoken: boolean }[];
  more: string[];
};


/**
 * The family view: what the parent Reading & writing tab shows. `nowMs` is
 * the caller's clock (a query reads Date.now() once and passes it).
 */
export async function parentReadingWriting(
  ctx: QueryCtx,
  scholar: Doc<"users">,
  nowMs: number,
) {
  const { windowStartMs, windowStartsDay, timeZone } = await readingWritingWindow(
    ctx.db,
    scholar,
    nowMs,
  );
  const words = await newWordsForScholar(ctx.db, scholar._id, {
    windowStartMs,
    nowMs,
    timeZone,
  });
  const newWords: FamilyNewWords | null = words
    ? {
        count: words.count,
        sinceDay: dayKeyForTimezone(words.sinceMs, timeZone),
        // A school day key, so the date reads the same in any viewer's zone.
        featured: words.featured.map((f) => ({
          word: f.word,
          firstUsedDay: dayKeyForTimezone(f.firstUsedAt, timeZone),
          spoken: f.spoken,
        })),
        more: words.more,
      }
    : null;
  return {
    windowStartsDay,
    newWords,
  };
}

export type StaffNewWord = {
  word: string;
  tier: "uncommon" | "rare";
  firstUsedDay: string;
  /** The child's own sentence, as written (staff only). */
  sentence: string;
  /** Dictated: speech-to-text wrote it down and may have misheard. */
  spoken: boolean;
};

/** The staff view: recent first uses in the tab's window, newest first, with
 *  the sentence each word first appeared in. */
export async function staffReadingWriting(
  ctx: QueryCtx,
  scholar: Doc<"users">,
  nowMs: number,
) {
  const { windowStartMs, timeZone } = await readingWritingWindow(ctx.db, scholar, nowMs);
  const rows = await recentNewWordsForScholar(ctx.db, scholar._id, {
    windowStartMs,
    nowMs,
    limit: STAFF_NEW_WORDS_LIMIT,
  });
  const newWords: StaffNewWord[] = rows.map((row) => ({
    word: row.word,
    tier: row.tier,
    firstUsedDay: dayKeyForTimezone(row.firstUsedAt, timeZone),
    sentence: row.sentence,
    spoken: row.spoken === true,
  }));
  return {
    windowStartsDay: dayKeyForTimezone(windowStartMs, timeZone),
    newWords,
  };
}

/** Family reads exclude program guests and visitors, as the portal does. */
export function familyMayRead(scholar: Doc<"users"> | null): scholar is Doc<"users"> {
  return (
    !!scholar && scholar.role === ROLES.SCHOLAR && !isProgramGuest(scholar) && !isVisitor(scholar)
  );
}

/** For the parent aide's tool. The caller has already resolved `scholarId`
 *  within the parent's own children. The same result as the tab
 *  (`parents.childReadingWriting`), reading and writing levels included, so
 *  the aide describes what the parent sees. */
export const forParentAide = internalQuery({
  args: { scholarId: v.id("users") },
  handler: async (ctx, args) => {
    const scholar = await ctx.db.get(args.scholarId);
    if (!familyMayRead(scholar)) return null;
    // t11-ok: the window and the 28-day counts move by days; the tool reads once.
    const base = await parentReadingWriting(ctx, scholar, Date.now());
    return { ...base, competencies: await parentCompetencies(ctx, scholar) };
  },
});

/** For the staff aide's and Slack bot's tool. The caller has already resolved
 *  `scholarId` within the staff member's institution lens. */
export const forStaffAide = internalQuery({
  args: { scholarId: v.id("users") },
  handler: async (ctx, args: { scholarId: Id<"users"> }) => {
    const scholar = await ctx.db.get(args.scholarId);
    if (!scholar || scholar.role !== ROLES.SCHOLAR) return null;
    // t11-ok: the window moves by days; the tool reads once.
    return await staffReadingWriting(ctx, scholar, Date.now());
  },
});
