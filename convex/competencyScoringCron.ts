// Monthly scoring pass for the Reading & writing and Science competency levels.
//
// Scored levels need a monthly history: a later read compares scorings a few
// school months apart to show a pace. Before this, a `competencyScores` row
// only appeared when a teacher clicked Score / Update scores, so a scholar
// nobody clicked for had no history at all.
//
// On the 1st of each month this schedules `competencyScoring.scoreScholar` for
// every enrolled scholar (the roster the Skills pages show by default) in every
// live school, once per scored framework. A pass whose evidence is unchanged
// since the last one skips before any model call, so an idle scholar costs a
// read. A pair scored within `RESCORE_DEBOUNCE_MS` (a teacher just clicked) is
// left alone.
//
// Passes start 30 seconds apart instead of all at once: each pass already runs
// up to 6 model calls in parallel, and a whole school at once would trip the
// provider's rate limits. The scheduling itself goes out in batches, since one
// mutation may schedule at most 1,000 functions and a rollback past that would
// skip everyone's pass that month.

import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { RESCORE_DEBOUNCE_MS } from "./competencyScores";
import { scholarIdsForInstitution } from "./lib/scholarEnrollment";
import { isCurrentScholar, isEnrolledScholar } from "./lib/enrollmentStanding";
import { HUMANITIES, SCIENCE } from "../shared/competencyFrameworks";

export const MONTHLY_SCORING_SPACING_MS = 30_000;

/** Passes one batch schedules, well under the 1,000 a mutation may. */
const PASSES_PER_BATCH = 400;

const SCORED_FRAMEWORKS = [HUMANITIES.key, SCIENCE.key];

export const scheduleMonthlyScoring = internalMutation({
  args: {},
  handler: async (ctx) => {
    const pairs: Array<{ scholarId: Id<"users">; framework: string }> = [];
    // A scholar on two schools' rolls is scored once.
    const seen = new Set<Id<"users">>();

    const institutions = await ctx.db.query("institutions").collect();
    for (const institution of institutions) {
      if (institution.disabledAt !== undefined) continue;

      // Same set as the Skills roster's default: scholars of the school who
      // are enrolled (not Extended Education guests or visitors) and haven't
      // withdrawn.
      const scholarIds = await scholarIdsForInstitution(ctx, institution._id);
      for (const scholarId of scholarIds) {
        if (seen.has(scholarId)) continue;
        seen.add(scholarId);
        const scholar = await ctx.db.get(scholarId);
        if (!scholar || !isEnrolledScholar(scholar) || !isCurrentScholar(scholar)) continue;
        for (const framework of SCORED_FRAMEWORKS) pairs.push({ scholarId, framework });
      }
    }
    // Each batch reads its own pairs' scores, so this mutation's reads stay
    // one per scholar however large the rolls grow. One origin for every
    // batch keeps the spacing even across them.
    const origin = Date.now();
    for (let start = 0; start < pairs.length; start += PASSES_PER_BATCH) {
      await ctx.scheduler.runAfter(0, internal.competencyScoringCron.schedulePasses, {
        pairs: pairs.slice(start, start + PASSES_PER_BATCH),
        firstAt: origin + start * MONTHLY_SCORING_SPACING_MS,
      });
    }
    return { pairs: pairs.length };
  },
});

/**
 * One batch of the month's passes, starting at `firstAt` and spaced
 * MONTHLY_SCORING_SPACING_MS apart. A pair scored within RESCORE_DEBOUNCE_MS
 * (a teacher just clicked) is left out and keeps its slot empty.
 */
export const schedulePasses = internalMutation({
  args: {
    pairs: v.array(v.object({ scholarId: v.id("users"), framework: v.string() })),
    firstAt: v.number(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    let scheduled = 0;
    let skipped = 0;
    for (const [index, pair] of args.pairs.entries()) {
      // The newest current row is the last pass's (a pass stamps every row it
      // writes with its own time), so one read per pair keeps a full batch
      // well inside a mutation's read limits.
      const newest = await ctx.db
        .query("competencyScores")
        .withIndex("by_scholar_framework_current", (q) =>
          q.eq("scholarId", pair.scholarId).eq("framework", pair.framework).eq("isSuperseded", false),
        )
        .order("desc")
        .first();
      const lastScoredAt = newest?.scoredAt ?? null;
      if (lastScoredAt !== null && now - lastScoredAt < RESCORE_DEBOUNCE_MS) {
        skipped++;
        continue;
      }
      await ctx.scheduler.runAt(
        args.firstAt + index * MONTHLY_SCORING_SPACING_MS,
        internal.competencyScoring.scoreScholar,
        pair,
      );
      scheduled++;
    }
    return { scheduled, skipped };
  },
});
