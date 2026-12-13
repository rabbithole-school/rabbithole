/**
 * Skills › Science, the teacher page: which NGSS performance expectations
 * each scholar has shown, by band and strand, the notes behind each one, and
 * which expectations nobody in a group has shown yet. The rules (bands,
 * strands, the ladder, the level-2 bar, the four states) are in
 * shared/scienceStanding.ts.
 *
 * Teacher-only. Nothing a parent or scholar reads uses it (Andy, 2026-12-02:
 * science stays off the parent side for now).
 *
 * A teacher checks the tagger here: each note under an expectation has a
 * "Doesn't fit" action that takes the tag off that note and keeps it off
 * through a re-tag (setTagRejected; masteryObservations.patchStandardIds
 * honours it), and "Put back" undoes it. The rejection lives on the note, so
 * a note written fresh (a re-run scan, a later observation) is tagged anew.
 */

import { v } from "convex/values";
import type { QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { teacherMutation, teacherQuery } from "./lib/customFunctions";
import { filterToAccessibleScholars, requireActiveScholarAccess } from "./lib/access";
import {
  LADDER_STRANDS,
  SCIENCE_BANDS,
  SCIENCE_SHOWN_FROM,
  SCIENCE_STRANDS,
  WRONG_IDEA_EVIDENCE,
  expectationState,
  monthsPerExpectation,
  scienceBandOf,
  scienceStrandOf,
  type ExpectationState,
  type ScienceBand,
  type ScienceStrand,
  type BandTotals,
} from "../shared/scienceStanding";
import { MAX_MATRIX_SCHOLARS } from "../shared/competencyLevels";
import { paceReading, type PaceReading } from "../shared/paceLens";
import { PaceClock } from "./lib/paceWindow";
import { scholarInstitutionId } from "./lib/scholarEnrollment";
import { currentReportingPeriod } from "./mathPortrait";
import { paceWindowStart } from "./lib/practice/frontierGrade";

// NGSS_SUBJECT in convex/ngssData.ts. Not imported from there, so this module
// doesn't bundle the whole NGSS dataset.
const NGSS_SUBJECT = "Science";

type Expectation = { code: string; description: string; band: ScienceBand; strand: ScienceStrand };

const strandArg = v.union(v.literal("PS"), v.literal("LS"), v.literal("ESS"), v.literal("ETS"));

type ExpectationIndex = {
  /** One per code, sorted by code. */
  list: Expectation[];
  /** Every imported row's id to its code (a re-import can leave two rows per code). */
  codeById: Map<string, string>;
  /** One id per code, for the "Doesn't fit" action and its undo. */
  idByCode: Map<string, Id<"standards">>;
};

async function loadExpectations(ctx: QueryCtx): Promise<ExpectationIndex> {
  const leaves = await ctx.db
    .query("standards")
    .withIndex("by_subject_leaf", (q) => q.eq("subject", NGSS_SUBJECT).eq("isLeaf", true))
    .collect();
  const byCode = new Map<string, Expectation>();
  const codeById = new Map<string, string>();
  const idByCode = new Map<string, Id<"standards">>();
  for (const row of leaves) {
    const code = row.notation;
    const band = scienceBandOf(code);
    const strand = scienceStrandOf(code);
    if (!code || !band || !strand) continue;
    codeById.set(row._id, code);
    if (!byCode.has(code)) {
      byCode.set(code, { code, description: row.description, band, strand });
      idByCode.set(code, row._id);
    }
  }
  const list = [...byCode.values()].sort((a, b) =>
    a.code.localeCompare(b.code, undefined, { numeric: true }),
  );
  return { list, codeById, idByCode };
}

async function currentNotes(ctx: QueryCtx, scholarId: Id<"users">) {
  return await ctx.db
    .query("masteryObservations")
    .withIndex("by_scholar_current", (q) => q.eq("scholarId", scholarId).eq("isSuperseded", false))
    .collect();
}

type Evidence = { bestLevel: number | null; hasWrongIdea: boolean; hasAddressedWrongIdea: boolean };

const isAddressed = (note: Doc<"masteryObservations">) => note.misconceptionStatus === "addressed";

/** The evidence on each expectation code, from a scholar's current notes. */
function evidenceByCode(
  notes: readonly Doc<"masteryObservations">[],
  codeById: ReadonlyMap<string, string>,
): Map<string, Evidence> {
  const out = new Map<string, Evidence>();
  for (const note of notes) {
    const codes = new Set<string>();
    for (const id of note.standardIds ?? []) {
      const code = codeById.get(id);
      if (code) codes.add(code);
    }
    for (const code of codes) {
      const cur = out.get(code) ?? { bestLevel: null, hasWrongIdea: false, hasAddressedWrongIdea: false };
      if (note.evidenceType !== WRONG_IDEA_EVIDENCE) {
        cur.bestLevel = Math.max(cur.bestLevel ?? -Infinity, note.masteryLevel);
      } else if (isAddressed(note)) cur.hasAddressedWrongIdea = true;
      else cur.hasWrongIdea = true;
      out.set(code, cur);
    }
  }
  return out;
}

function stateOf(evidence: Evidence | undefined): ExpectationState {
  return expectationState(evidence ?? { bestLevel: null, hasWrongIdea: false, hasAddressedWrongIdea: false });
}

/**
 * The class matrix: per scholar, per band and strand, how many expectations
 * are shown, have only a wrong idea on record, or were seen below the bar. A
 * band's total is the same for everyone, so the totals come once. Only the
 * band and strand pairs that hold expectations are listed (engineering design
 * has middle school only).
 */
export const forScholars = teacherQuery({
  args: { scholarIds: v.array(v.id("users")) },
  handler: async (ctx, args) => {
    const requested = [...new Set(args.scholarIds)];
    if (requested.length > MAX_MATRIX_SCHOLARS) {
      throw new Error(`Select ${MAX_MATRIX_SCHOLARS} scholars or fewer.`);
    }
    const scholarIds = await filterToAccessibleScholars(ctx, ctx.user, requested);
    const { list, codeById } = await loadExpectations(ctx);
    const key = (band: ScienceBand, strand: ScienceStrand) => `${band}|${strand}`;
    const totals: { band: ScienceBand; strand: ScienceStrand; total: number }[] = [];
    for (const b of SCIENCE_BANDS) {
      for (const st of SCIENCE_STRANDS) {
        const total = list.filter((e) => e.band === b.key && e.strand === st.key).length;
        if (total > 0) totals.push({ band: b.key, strand: st.key, total });
      }
    }

    const scholars = [];
    for (const scholarId of scholarIds) {
      const evidence = evidenceByCode(await currentNotes(ctx, scholarId), codeById);
      const counts = new Map(totals.map((t) => [key(t.band, t.strand), { shown: 0, wrongIdea: 0, seen: 0 }]));
      for (const e of list) {
        const state = stateOf(evidence.get(e.code));
        const c = counts.get(key(e.band, e.strand))!;
        if (state === "shown") c.shown += 1;
        else if (state === "wrong_idea") c.wrongIdea += 1;
        else if (state === "seen") c.seen += 1;
      }
      scholars.push({
        scholarId,
        cells: totals.map((t) => ({ band: t.band, strand: t.strand, ...counts.get(key(t.band, t.strand))! })),
      });
    }
    return { totals, scholars };
  },
});

/** How many replaced notes a chain is followed through before the history
 *  counts as incomplete (and the expectation is left out of the pace rather
 *  than given a first showing it may not have). */
const MAX_CHAIN = 50;

const isNotYet = (note: Doc<"masteryObservations">) =>
  note.evidenceType === WRONG_IDEA_EVIDENCE || note.masteryLevel < SCIENCE_SHOWN_FROM;

type PaceTally = { learnedMonths: number; learned: number; known: number };

/** The ladders a pace is read on: all of science, and each strand's. */
function paceLadders(list: readonly Expectation[]) {
  const totalsFor = (strand: ScienceStrand | null) => (band: ScienceBand) =>
    list.filter((e) => e.band === band && (strand === null || e.strand === strand)).length;
  return {
    expectationByCode: new Map(list.map((e) => [e.code, e])),
    allTotals: totalsFor(null),
    strandTotals: new Map<ScienceStrand, BandTotals>(LADDER_STRANDS.map((strand) => [strand, totalsFor(strand)])),
  };
}

/**
 * What a scholar newly showed in a window, on all of science and on each
 * strand: the Pace lens's evidence (shared/paceLens.ts), for the last school
 * month in a matrix cell and for the term in a scholar's panel.
 *
 * An expectation counts once it is shown today and its first showing fell in
 * the window. Every such first showing counts as learned (Andy, 2026-12-10):
 * science has no check-ins, so the observer's first note on an idea usually
 * already shows it, and asking for a "not yet" note first left most of a
 * class at 0×. So the pace includes ideas a scholar already knew, and the
 * page says so (SCIENCE_PACE_CAVEAT).
 *
 * The first showing is read off the scholar's whole record in every subject
 * holding a current note on the idea, replaced notes included: a
 * re-observation replaces the note it updates (linked by `supersedesId`), and
 * a merged near-duplicate is replaced without a link, so the current notes
 * alone can hide an earlier showing. A note counts toward an expectation when
 * it is tagged with it, or when it is untagged and sits in the chain of one
 * that is (notes from before tagging); a note tagged only with other
 * expectations is their history, not this one's.
 *
 * An expectation's months are its band's grades over the band's expectations
 * (`monthsPerExpectation`), on the same ladder its row's level uses: all of
 * science for the content knowledge row, the strand for a strand row.
 */
async function sciencePaceTallies(
  ctx: QueryCtx,
  scholarId: Id<"users">,
  notes: readonly Doc<"masteryObservations">[],
  codeById: ReadonlyMap<string, string>,
  ladders: ReturnType<typeof paceLadders>,
  window: { startMs: number; endMs: number },
): Promise<{ overall: PaceTally; byStrand: Map<ScienceStrand, PaceTally> }> {
  const tally = (): PaceTally => ({ learnedMonths: 0, learned: 0, known: 0 });
  const overall = tally();
  const byStrand = new Map<ScienceStrand, PaceTally>(LADDER_STRANDS.map((strand) => [strand, tally()]));

  const codesOf = (note: Doc<"masteryObservations">) => {
    const codes = new Set<string>();
    for (const id of note.standardIds ?? []) {
      const code = codeById.get(id);
      if (code) codes.add(code);
    }
    return codes;
  };
  // Candidates: shown today, with a current note inside the window. A note
  // only ever replaces older ones, so without one the first showing is older.
  const state = evidenceByCode(notes, codeById);
  const candidates = new Set<string>();
  for (const note of notes) {
    if (note.observedAt <= window.startMs) continue;
    for (const code of codesOf(note)) {
      if (stateOf(state.get(code)) === "shown") candidates.add(code);
    }
  }
  if (candidates.size === 0) return { overall, byStrand };

  // The scholar's whole record in every subject holding a current note on a
  // candidate (an idea shown in Biology last term and in Physics this week
  // was shown last term), replaced notes included.
  const domains = new Set<string>();
  for (const note of notes) {
    if ([...codesOf(note)].some((code) => candidates.has(code))) domains.add(note.domain);
  }
  const history = new Map<string, Doc<"masteryObservations">>();
  for (const domain of domains) {
    const rows = await ctx.db
      .query("masteryObservations")
      .withIndex("by_scholar_domain", (q) => q.eq("scholarId", scholarId).eq("domain", domain))
      .collect();
    for (const row of rows) history.set(row._id, row);
  }
  const tagged = new Map<string, Doc<"masteryObservations">[]>();
  for (const note of history.values()) {
    for (const code of codesOf(note)) {
      if (!candidates.has(code)) continue;
      const bucket = tagged.get(code) ?? [];
      bucket.push(note);
      tagged.set(code, bucket);
    }
  }

  for (const code of candidates) {
    // The notes about this expectation: tagged with it, and the untagged
    // notes each one replaced.
    const about = new Map<string, Doc<"masteryObservations">>();
    let complete = true;
    for (const note of tagged.get(code) ?? []) {
      about.set(note._id, note);
      let prev = note.supersedesId;
      for (let hops = 0; prev; hops++) {
        if (hops >= MAX_CHAIN) {
          complete = false;
          break;
        }
        const older = history.get(prev) ?? (await ctx.db.get(prev));
        if (!older || about.has(older._id)) break;
        const codes = codesOf(older);
        // Another expectation's note ends the chain; one tagged with this
        // expectation is read in its own right (or here, from another subject).
        if (codes.size > 0 && !codes.has(code)) break;
        about.set(older._id, older);
        if (codes.has(code) && history.has(older._id)) break;
        prev = older.supersedesId;
      }
    }
    if (!complete) continue;
    const record = [...about.values()];
    const firstShownAt = Math.min(...record.filter((n) => !isNotYet(n)).map((n) => n.observedAt));
    if (!(firstShownAt > window.startMs && firstShownAt <= window.endMs)) continue;
    const expectation = ladders.expectationByCode.get(code)!;
    const add = (t: PaceTally, months: number) => {
      t.learned += 1;
      t.learnedMonths += months;
    };
    add(overall, monthsPerExpectation(expectation.band, ladders.allTotals));
    const strandTally = byStrand.get(expectation.strand);
    const totals = ladders.strandTotals.get(expectation.strand);
    if (strandTally && totals) add(strandTally, monthsPerExpectation(expectation.band, totals));
  }
  return { overall, byStrand };
}

/**
 * The Pace lens on Skills › Science for one scholar: the pace on all of
 * science and on each strand over the last school month
 * (`sciencePaceTallies`). One scholar per query, so a big class can't push a
 * single read past Convex's limits; the matrix fans out with `useQueries`,
 * and only while the lens is on.
 */
export const paceForScholar = teacherQuery({
  args: { scholarId: v.id("users") },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    const scholar = await ctx.db.get(args.scholarId);
    if (!scholar) return null;
    // An adult learner's school comes from their membership, not the user row.
    // t11-ok: a month-long window; a page left open a day reads a day-old month.
    const clock = new PaceClock(ctx, Date.now());
    const window = await clock.lastSchoolMonth(
      await scholarInstitutionId(ctx, args.scholarId),
      scholar._creationTime,
    );
    if (!window) return { overall: null, strands: [] };
    const { list, codeById } = await loadExpectations(ctx);
    const { overall, byStrand } = await sciencePaceTallies(
      ctx,
      args.scholarId,
      await currentNotes(ctx, args.scholarId),
      codeById,
      paceLadders(list),
      window,
    );
    const read = (t: PaceTally) => paceReading({ ...t, schoolMonths: window.schoolMonths });
    return {
      overall: read(overall),
      strands: [...byStrand].map(([strand, t]) => ({ strand, pace: read(t) })),
    };
  },
});

/**
 * One scholar's strand, for the panel a content knowledge cell opens: every
 * expectation in the strand (all of science without one) with its band, its
 * state and the notes tagged with it, newest first. A note a teacher took the
 * tag off still shows under it, marked, so "Put back" works.
 */
export const forScholarStrand = teacherQuery({
  args: {
    scholarId: v.id("users"),
    strand: v.optional(strandArg),
  },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    const { list, codeById, idByCode } = await loadExpectations(ctx);
    const notes = await currentNotes(ctx, args.scholarId);
    const evidence = evidenceByCode(notes, codeById);

    // The term's pace for the panel (the matrix cell shows the last school
    // month): the school's current term, from the day the scholar joined if
    // later, on the class-day clock, as Math's panel reads its term pace.
    // t11-ok: a term-long window; a panel left open a day reads a day-old term.
    const now = Date.now();
    const scholar = await ctx.db.get(args.scholarId);
    const institutionId = await scholarInstitutionId(ctx, args.scholarId);
    const period = scholar ? await currentReportingPeriod(ctx.db, institutionId, now) : null;
    let termPace: { periodLabel: string; pace: PaceReading } | null = null;
    if (scholar && period && args.strand !== "ETS") {
      const startMs = paceWindowStart(period.startsAt, scholar._creationTime);
      const endMs = Math.min(now, period.endsAt);
      const { overall, byStrand } = await sciencePaceTallies(ctx, args.scholarId, notes, codeById, paceLadders(list), {
        startMs,
        endMs,
      });
      const tally = args.strand === undefined ? overall : byStrand.get(args.strand);
      if (tally) {
        termPace = {
          periodLabel: period.label,
          pace: paceReading({
            ...tally,
            schoolMonths: await new PaceClock(ctx, now).schoolMonthsBetween(institutionId, startMs, endMs),
          }),
        };
      }
    }

    type NoteRow = {
      id: Id<"masteryObservations">;
      conceptLabel: string;
      evidenceSummary: string;
      masteryLevel: number;
      isWrongIdea: boolean;
      /** A wrong idea a teacher marked addressed. */
      isAddressed: boolean;
      observedAt: number;
      sessionId: Id<"sessions"> | null;
      portfolioItemId: Id<"portfolioItems"> | null;
      removed: boolean;
    };
    const notesByCode = new Map<string, NoteRow[]>();
    for (const note of notes) {
      const tagged = new Set<string>();
      const removed = new Set<string>();
      for (const id of note.standardIds ?? []) {
        const code = codeById.get(id);
        if (code) tagged.add(code);
      }
      for (const id of note.rejectedStandardIds ?? []) {
        const code = codeById.get(id);
        if (code && !tagged.has(code)) removed.add(code);
      }
      for (const [code, isRemoved] of [
        ...[...tagged].map((c) => [c, false] as const),
        ...[...removed].map((c) => [c, true] as const),
      ]) {
        const rows = notesByCode.get(code) ?? [];
        rows.push({
          id: note._id,
          conceptLabel: note.conceptLabel,
          evidenceSummary: note.evidenceSummary,
          masteryLevel: note.masteryLevel,
          isWrongIdea: note.evidenceType === WRONG_IDEA_EVIDENCE,
          isAddressed: note.evidenceType === WRONG_IDEA_EVIDENCE && isAddressed(note),
          observedAt: note.observedAt,
          sessionId: note.sessionId ?? null,
          portfolioItemId: note.portfolioItemId ?? null,
          removed: isRemoved,
        });
        notesByCode.set(code, rows);
      }
    }

    const expectations = list
      .filter((e) => args.strand === undefined || e.strand === args.strand)
      .map((e) => ({
        code: e.code,
        description: e.description,
        band: e.band,
        standardId: idByCode.get(e.code)!,
        state: stateOf(evidence.get(e.code)),
        notes: (notesByCode.get(e.code) ?? []).sort((a, b) => b.observedAt - a.observedAt),
      }));
    return { strand: args.strand ?? null, expectations, termPace };
  },
});

/**
 * A strand across a group of scholars, for the panel a strand's row label
 * opens: every expectation in the strand with how many of them have shown it,
 * have only a wrong idea on record, or were seen below the bar. The panel lists
 * the ones nobody has shown, so a teacher can plan an activity that covers
 * them.
 */
export const forGroupStrand = teacherQuery({
  args: { scholarIds: v.array(v.id("users")), strand: strandArg },
  handler: async (ctx, args) => {
    const requested = [...new Set(args.scholarIds)];
    if (requested.length > MAX_MATRIX_SCHOLARS) {
      throw new Error(`Select ${MAX_MATRIX_SCHOLARS} scholars or fewer.`);
    }
    const scholarIds = await filterToAccessibleScholars(ctx, ctx.user, requested);
    const { list, codeById } = await loadExpectations(ctx);
    const inStrand = list.filter((e) => e.strand === args.strand);
    const tally = new Map(inStrand.map((e) => [e.code, { shownBy: 0, wrongIdeaBy: 0, seenBy: 0 }]));
    for (const scholarId of scholarIds) {
      const evidence = evidenceByCode(await currentNotes(ctx, scholarId), codeById);
      for (const e of inStrand) {
        const state = stateOf(evidence.get(e.code));
        const t = tally.get(e.code)!;
        if (state === "shown") t.shownBy += 1;
        else if (state === "wrong_idea") t.wrongIdeaBy += 1;
        else if (state === "seen") t.seenBy += 1;
      }
    }
    return {
      strand: args.strand,
      scholarCount: scholarIds.length,
      expectations: inStrand.map((e) => ({
        code: e.code,
        description: e.description,
        band: e.band,
        ...tally.get(e.code)!,
      })),
    };
  },
});

/**
 * "Doesn't fit" (rejected: true) takes a science tag off a note and keeps it
 * off; "Put back" (rejected: false) restores it. Any of the code's imported
 * rows counts, so a re-import's second row comes off too.
 */
export const setTagRejected = teacherMutation({
  args: {
    observationId: v.id("masteryObservations"),
    standardId: v.id("standards"),
    rejected: v.boolean(),
  },
  handler: async (ctx, args) => {
    const note = await ctx.db.get(args.observationId);
    if (!note) throw new Error("That note isn't there any more.");
    await requireActiveScholarAccess(ctx, ctx.user, note.scholarId);
    const standard = await ctx.db.get(args.standardId);
    const code = standard?.notation;
    if (!standard || standard.subject !== NGSS_SUBJECT || !scienceBandOf(code)) {
      throw new Error("Only a science expectation can be taken off here.");
    }
    const { codeById } = await loadExpectations(ctx);
    const sameCode = (id: Id<"standards">) => codeById.get(id) === code;
    const tags = note.standardIds;
    const rejected = note.rejectedStandardIds ?? [];

    if (args.rejected) {
      if (rejected.some(sameCode) && !(tags ?? []).some(sameCode)) return;
      // Recorded even when the note is waiting to be re-tagged (or a re-tag
      // already dropped the tag), so the tagger can't put it back later.
      await ctx.db.patch(args.observationId, {
        ...(tags === undefined ? {} : { standardIds: tags.filter((id) => !sameCode(id)) }),
        rejectedStandardIds: [...rejected.filter((id) => !sameCode(id)), args.standardId],
      });
      return;
    }

    if (!rejected.some(sameCode)) return;
    await ctx.db.patch(args.observationId, {
      rejectedStandardIds: rejected.filter((id) => !sameCode(id)),
      // While a re-tag has the note unread, leave it unread: the tagger will
      // read it again, now free to tag this expectation.
      ...(tags === undefined
        ? {}
        : { standardIds: tags.some(sameCode) ? tags : [...tags, args.standardId] }),
    });
  },
});
