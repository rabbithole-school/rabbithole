/**
 * Competency scores — the teacher reads and writes for the standards lens
 * (table: competencyScores; scorer: convex/competencyScoring.ts; frameworks:
 * shared/competencyFrameworks.ts).
 *
 * Teacher ratings (table: competencyRatings) live here too: the competencies
 * a teacher rates by hand on the three-step scale (reading fluency's parts)
 * come back in the same rows, in framework order, with `rating` in place of a
 * level; `setRating` writes them. A teacher-rated part the scorer may
 * suggest a rating for (`Competency.suggestedFrom`) carries the current
 * suggestion (a `competencyScores` row with status "suggestion") on the
 * TEACHER reads only (`forScholar`, `forScholars`); it never counts as the
 * rating, and the family and report reads drop it before building rows.
 *
 * TEACHER-FACING, with one narrow family read. Every public function here is
 * a teacher wrapper with a per-scholar institution check. The one exception
 * is `parentCompetencies`, which `parents.childReadingWriting` calls behind
 * its guardian check (and `readingWriting.forParentAide`, behind the parent
 * aide's guardianship scope): top-level
 * areas and Writing's traits with their levels, what the child does well and
 * is working on (quoted spans stripped), the pieces' titles and dates, and a
 * rated area's parts with their ratings, nothing else
 * (`parentCompetencyAreas`). `competencyRowsForReport` feeds the staff-only
 * evidence of the parent-report drafter, behind its teacher check. Nothing a
 * scholar or the tutor reads reaches either table.
 */

import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { teacherMutation, teacherQuery } from "./lib/customFunctions";
import { filterToAccessibleScholars, requireActiveScholarAccess } from "./lib/access";
import {
  childrenOf,
  competencyFor,
  frameworkFor,
  isTeacherRated,
  type Competency,
  type CompetencyFramework,
  type CompetencyRating,
  type CompetencyScale,
} from "../shared/competencyFrameworks";
import {
  MAX_MATRIX_SCHOLARS,
  effectiveLevel,
  isHalfGrade,
  ratingSummary,
  rollupLevel,
  type RatingSummary,
} from "../shared/competencyLevels";
import { enrolledGradeRank, gradeEquivalentFromTag } from "../shared/gradeEquivalent";
import { scholarSlug } from "./lib/channels";
import { writeModeOf } from "./lib/readingLevels";
import { familyPoints } from "./lib/quotedSpans";
import { pieceKeyOf } from "./lib/competencyEvidence";
import { PaceClock } from "./lib/paceWindow";
import { scholarInstitutionId } from "./lib/scholarEnrollment";
import {
  MIN_SCHOOL_MONTHS_BETWEEN_SCORINGS,
  SCHOOL_MONTHS_PER_GRADE,
  type ScoredPaceReading,
} from "../shared/paceLens";
import { CLASS_DAYS_PER_SCHOOL_MONTH } from "../shared/schoolMonths";

/** A new pass may not be requested within this long of the last one finishing. */
export const RESCORE_DEBOUNCE_MS = 10 * 60 * 1000;

const pointValidator = v.object({ point: v.string(), quote: v.string() });
const strengthValidator = v.object({ point: v.string(), quote: v.string(), refId: v.optional(v.string()) });
const pieceValidator = v.object({
  kind: v.union(
    v.literal("writing"),
    v.literal("scan"),
    v.literal("submitted"),
    v.literal("answers"),
    v.literal("decibel_take"),
  ),
  refId: v.string(),
  sessionId: v.optional(v.id("sessions")),
  title: v.string(),
  date: v.number(),
  contentHash: v.optional(v.string()),
});

/**
 * Why a row has no level. The first three are stored; the rest exist only at
 * read time: `none_yet` (nothing measures it yet), `not_scored` (no pass has
 * run), `too_few_parts` (a roll-up with fewer measured children than its
 * `rollupMin`),
 * `not_rated` (a teacher-rated competency no teacher has rated).
 */
export type NoDataReason =
  | "no_pieces"
  | "too_few_pieces"
  | "not_elicited"
  | "none_yet"
  | "not_scored"
  | "too_few_parts"
  | "not_rated";

const ratingValidator = v.union(v.literal("developing"), v.literal("in_progress"), v.literal("proficient"));

/** Who rated a teacher-rated competency, and when. `byName` is null where the read doesn't resolve it. */
export interface CompetencyRated {
  note: string | null;
  byName: string | null;
  at: number;
}

/**
 * Where a teacher reads a piece: the scholar session it came from, or the
 * scan in the scholar's Portfolio. null when the source no longer exists.
 */
export type CompetencyPieceLink =
  | { type: "session"; sessionId: Id<"sessions"> }
  | { type: "portfolio"; itemId: Id<"portfolioItems"> };

/**
 * A suggested rating for an unconfirmed or differently rated part, from the
 * scholar's Decibel meter takes. Teacher reads only. Each point names the take
 * it rests on (`refId`, one of `pieces`).
 */
export interface CompetencySuggestion {
  rating: CompetencyRating;
  points: { point: string; quote: string; refId: string | null }[];
  pieces: CompetencyPiece[];
  at: number;
}

/** One piece a level rests on, as the teacher's read returns it. */
export interface CompetencyPiece {
  kind: Doc<"competencyScores">["pieces"][number]["kind"];
  refId: string;
  title: string;
  date: number;
  link: CompetencyPieceLink | null;
}

/** The key a piece's link is resolved under. */
export function pieceKey(piece: { kind: string; refId: string }): string {
  return pieceKeyOf(piece);
}

export interface CompetencyRow {
  competency: string;
  label: string;
  parent: string | null;
  evidence: Competency["evidence"];
  scale: CompetencyScale;
  /** The line a teacher rates against (teacher-rated competencies); else null. */
  description: string | null;
  /** The framework's teacher-facing caveat shown with the level (`Competency.note`); else null. */
  note: string | null;
  isRollup: boolean;
  scoreId: Id<"competencyScores"> | null;
  /** "rated": a teacher-rated competency with a rating (or a parent with a rated part). */
  status: "level" | "no_data" | "rated";
  /** The model's level (median run), or the roll-up's computed one. */
  modelLevel: number | null;
  /** What surfaces show: a teacher's override wins. */
  level: number | null;
  low: number | null;
  high: number | null;
  override: Doc<"competencyScores">["override"] | null;
  strengths: { point: string; quote: string }[];
  weaknesses: { point: string; quote: string }[];
  rationale: string | null;
  notElicited: string[];
  noDataReason: NoDataReason | null;
  pieces: CompetencyPiece[];
  pieceCount: number;
  scoredAt: number | null;
  /** A teacher-rated part's current rating; null when unrated or not teacher-rated. */
  rating: CompetencyRating | null;
  /** Note, rater and date of `rating`; null without one. */
  rated: CompetencyRated | null;
  /** A teacher-rated parent's parts: rated and proficient counts; null otherwise. */
  ratingSummary: RatingSummary | null;
  /** The scorer's current suggestion for a teacher-rated part; null without one, and always null on family and report reads. */
  suggestion: CompetencySuggestion | null;
}

/** The current teacher ratings, and rater names where the read resolved them. */
export interface RatingInput {
  stored: readonly Doc<"competencyRatings">[];
  raterNames?: ReadonlyMap<Id<"users">, string>;
}

async function currentRatings(
  ctx: Pick<QueryCtx, "db">,
  scholarId: Id<"users">,
  framework: string,
): Promise<Doc<"competencyRatings">[]> {
  return await ctx.db
    .query("competencyRatings")
    .withIndex("by_scholar_framework_current", (q) =>
      q.eq("scholarId", scholarId).eq("framework", framework).eq("isSuperseded", false),
    )
    .collect();
}

/** Each rater's display name, for "Rated by {name}". */
async function raterNames(
  ctx: Pick<QueryCtx, "db">,
  ratings: readonly Doc<"competencyRatings">[],
): Promise<Map<Id<"users">, string>> {
  const names = new Map<Id<"users">, string>();
  for (const id of new Set(ratings.map((r) => r.ratedBy))) {
    const user = await ctx.db.get(id);
    names.set(id, user?.name?.trim() || "A teacher");
  }
  return names;
}

/** The stored rows a family or report read may build from: every suggestion dropped. */
function withoutSuggestions(stored: readonly Doc<"competencyScores">[]): Doc<"competencyScores">[] {
  return stored.filter((row) => row.status !== "suggestion");
}

async function currentRows(
  ctx: Pick<QueryCtx, "db">,
  scholarId: Id<"users">,
  framework: string,
): Promise<Doc<"competencyScores">[]> {
  return await ctx.db
    .query("competencyScores")
    .withIndex("by_scholar_framework_current", (q) =>
      q.eq("scholarId", scholarId).eq("framework", framework).eq("isSuperseded", false),
    )
    .collect();
}

function emptyRow(competency: Competency, reason: NoDataReason): CompetencyRow {
  return {
    competency: competency.key,
    label: competency.label,
    parent: competency.parent ?? null,
    evidence: competency.evidence,
    scale: competency.scale ?? "grade",
    description: competency.description ?? null,
    note: competency.note?.teacher ?? null,
    isRollup: false,
    scoreId: null,
    status: "no_data",
    modelLevel: null,
    level: null,
    low: null,
    high: null,
    override: null,
    strengths: [],
    weaknesses: [],
    rationale: null,
    notElicited: [],
    noDataReason: reason,
    pieces: [],
    pieceCount: 0,
    scoredAt: null,
    rating: null,
    rated: null,
    ratingSummary: null,
    suggestion: null,
  };
}

/**
 * One row per framework competency, in framework order: stored rows as they
 * are, none_yet and never-scored competencies as no_data, teacher-rated ones
 * with their current rating, and parents rolled up from their children (a
 * level from effective levels; a teacher-rated parent's rated/proficient
 * counts). Pure over the stored rows.
 */
export function buildCompetencyRows(
  framework: CompetencyFramework,
  stored: readonly Doc<"competencyScores">[],
  /** Resolved links by `pieceKey`; a piece missing from it gets none. */
  links?: ReadonlyMap<string, CompetencyPieceLink | null>,
  ratings?: RatingInput,
  /** Attach suggestions (teacher reads only; family and report reads never pass it). */
  withSuggestions = false,
): CompetencyRow[] {
  const byKey = new Map(stored.filter((row) => row.status !== "suggestion").map((row) => [row.competency, row]));
  const suggestionByKey = new Map(
    withSuggestions ? stored.filter((row) => row.status === "suggestion").map((row) => [row.competency, row]) : [],
  );
  const ratingByKey = new Map((ratings?.stored ?? []).map((row) => [row.competency, row]));
  const rows = new Map<string, CompetencyRow>();
  for (const competency of framework.competencies) {
    if (childrenOf(framework, competency.key).length > 0) continue;
    if (isTeacherRated(competency)) {
      const rated = ratingByKey.get(competency.key);
      const suggested = suggestionByKey.get(competency.key);
      const suggestion = suggested ? toSuggestion(suggested, links) : null;
      rows.set(
        competency.key,
        rated
          ? {
              ...emptyRow(competency, "not_rated"),
              status: "rated",
              noDataReason: null,
              rating: rated.rating,
              rated: {
                note: rated.note ?? null,
                byName: ratings?.raterNames?.get(rated.ratedBy) ?? null,
                at: rated.ratedAt,
              },
              suggestion,
            }
          : { ...emptyRow(competency, "not_rated"), suggestion },
      );
      continue;
    }
    if (competency.evidence === "none_yet") {
      rows.set(competency.key, emptyRow(competency, "none_yet"));
      continue;
    }
    const row = byKey.get(competency.key);
    if (!row) {
      rows.set(competency.key, emptyRow(competency, "not_scored"));
      continue;
    }
    const level = effectiveLevel(row);
    rows.set(competency.key, {
      ...emptyRow(competency, row.noDataReason ?? "not_scored"),
      scoreId: row._id,
      status: level === null ? "no_data" : "level",
      modelLevel: row.level ?? null,
      level,
      low: row.override ? null : (row.low ?? null),
      high: row.override ? null : (row.high ?? null),
      override: row.override ?? null,
      strengths: row.strengths,
      weaknesses: row.weaknesses,
      rationale: row.rationale ?? null,
      notElicited: row.notElicited,
      noDataReason: level === null ? (row.noDataReason ?? null) : null,
      pieces: row.pieces.map((p) => toPiece(p, links)),
      pieceCount: row.pieceCount,
      scoredAt: row.scoredAt,
    });
  }
  // Parents, from their children's effective levels.
  for (const competency of framework.competencies) {
    const children = childrenOf(framework, competency.key);
    if (children.length === 0) continue;
    const childRows = children.map((c) => rows.get(c.key));
    if (isTeacherRated(competency)) {
      const summary = ratingSummary(childRows.map((r) => r?.rating ?? null));
      rows.set(competency.key, {
        ...emptyRow(competency, "not_rated"),
        isRollup: true,
        status: summary.rated > 0 ? "rated" : "no_data",
        noDataReason: summary.rated > 0 ? null : "not_rated",
        ratingSummary: summary,
      });
      continue;
    }
    // Every graded parent sets rollupMin (the framework test pins it); a
    // missing one demands every child.
    const level = rollupLevel(
      childRows.map((r) => r?.level ?? null),
      competency.rollupMin ?? children.length,
    );
    const scoredAts = childRows.map((r) => r?.scoredAt).filter((t): t is number => typeof t === "number");
    rows.set(competency.key, {
      ...emptyRow(competency, "too_few_parts"),
      isRollup: true,
      status: level === null ? "no_data" : "level",
      modelLevel: level,
      level,
      noDataReason: level === null ? "too_few_parts" : null,
      scoredAt: scoredAts.length > 0 ? Math.max(...scoredAts) : null,
    });
  }
  return framework.competencies.map((c) => rows.get(c.key) as CompetencyRow);
}

function toPiece(
  p: Doc<"competencyScores">["pieces"][number],
  links: ReadonlyMap<string, CompetencyPieceLink | null> | undefined,
): CompetencyPiece {
  return { kind: p.kind, refId: p.refId, title: p.title, date: p.date, link: links?.get(pieceKey(p)) ?? null };
}

/** A stored suggestion row as a row's `suggestion`; null when it carries no rating. */
function toSuggestion(
  row: Doc<"competencyScores">,
  links: ReadonlyMap<string, CompetencyPieceLink | null> | undefined,
): CompetencySuggestion | null {
  if (!row.suggestedRating) return null;
  return {
    rating: row.suggestedRating,
    points: row.strengths.map((p) => ({ point: p.point, quote: p.quote, refId: p.refId ?? null })),
    pieces: row.pieces.map((p) => toPiece(p, links)),
    at: row.scoredAt,
  };
}

/**
 * Each stored piece's link, keyed by `pieceKey`. A piece from a session links
 * to that session (stored on rows scored since 2026-11-25; older rows resolve
 * it from the artifact, deliverable or session the refId names); a scan links
 * to its portfolio item. A source that is gone, or a session that isn't this
 * scholar's, gets null. Teacher-only: the caller has checked access.
 */
export async function resolvePieceLinks(
  ctx: Pick<QueryCtx, "db">,
  scholarId: Id<"users">,
  stored: readonly Doc<"competencyScores">[],
): Promise<Map<string, CompetencyPieceLink | null>> {
  const links = new Map<string, CompetencyPieceLink | null>();
  for (const row of stored) {
    for (const piece of row.pieces) {
      const key = pieceKey(piece);
      if (links.has(key)) continue;
      links.set(key, await resolvePieceLink(ctx, scholarId, piece));
    }
  }
  return links;
}

async function resolvePieceLink(
  ctx: Pick<QueryCtx, "db">,
  scholarId: Id<"users">,
  piece: Doc<"competencyScores">["pieces"][number],
): Promise<CompetencyPieceLink | null> {
  if (piece.kind === "scan" || piece.kind === "decibel_take") {
    const itemId = ctx.db.normalizeId("portfolioItems", piece.refId);
    const item = itemId ? await ctx.db.get(itemId) : null;
    return item ? { type: "portfolio", itemId: item._id } : null;
  }
  let sessionId: Id<"sessions"> | null = piece.sessionId ?? null;
  if (sessionId === null) {
    if (piece.kind === "answers") {
      sessionId = ctx.db.normalizeId("sessions", piece.refId);
    } else if (piece.kind === "writing") {
      const artifactId = ctx.db.normalizeId("artifacts", piece.refId);
      sessionId = (artifactId ? await ctx.db.get(artifactId) : null)?.sessionId ?? null;
    } else {
      const deliverableId = ctx.db.normalizeId("deliverables", piece.refId);
      sessionId = (deliverableId ? await ctx.db.get(deliverableId) : null)?.sessionId ?? null;
    }
  }
  const session = sessionId ? await ctx.db.get(sessionId) : null;
  return session && session.userId === scholarId ? { type: "session", sessionId: session._id } : null;
}

/**
 * One scholar's rows in one framework, exactly as the teacher's Skills tab
 * builds them (`forScholar`), without piece links or rater names. For the
 * parent-report drafter, which runs only behind a teacher's access check
 * (`parentReports.requestDraft` / `draftAllForScholar`, and the composer's
 * evidence pane). The CALLER owns that check.
 */
export async function competencyRowsForReport(
  ctx: Pick<QueryCtx, "db">,
  scholarId: Id<"users">,
  frameworkKey: string,
): Promise<CompetencyRow[]> {
  const framework = frameworkFor(frameworkKey);
  // A suggestion never reaches a report: dropped here, and never attached.
  const stored = withoutSuggestions(await currentRows(ctx, scholarId, framework.key));
  const ratings = await currentRatings(ctx, scholarId, framework.key);
  return buildCompetencyRows(framework, stored, undefined, { stored: ratings });
}

/** A teacher's read of one scholar's competencies in one framework. */
export const forScholar = teacherQuery({
  args: {
    scholarId: v.id("users"),
    framework: v.string(),
    /** The client's clock, minute-rounded: the grade-equivalent anchor. */
    asOfMs: v.number(),
  },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    const framework = frameworkFor(args.framework);
    const scholar = await ctx.db.get(args.scholarId);
    const stored = await currentRows(ctx, args.scholarId, framework.key);
    const ratings = await currentRatings(ctx, args.scholarId, framework.key);
    const scoredAts = stored.map((row) => row.scoredAt);
    return {
      framework: framework.key,
      frameworkLabel: framework.label,
      frameworkVersion: framework.version,
      rows: buildCompetencyRows(
        framework,
        stored,
        await resolvePieceLinks(ctx, args.scholarId, stored),
        { stored: ratings, raterNames: await raterNames(ctx, ratings) },
        true,
      ),
      scholarId: args.scholarId,
      /** The profile path's slug, for a scan's Portfolio link. */
      scholarSlug: scholarSlug(scholar?.username, args.scholarId),
      enrolledGradeRank: enrolledGradeRank(scholar?.gradeLevel),
      gradeEquivalent: gradeEquivalentFromTag(scholar?.gradeLevel, new Date(args.asOfMs)),
      asOfMs: args.asOfMs,
      lastScoredAt: scoredAts.length > 0 ? Math.max(...scoredAts) : null,
    };
  },
});

/** A rated part of a teacher-rated area, as a family sees it: label and rating only. */
export interface ParentRatedPart {
  key: string;
  label: string;
  rating: CompetencyRating;
}

/** A piece a level rests on, as a family sees it: no ref, session or link. */
export type ParentCompetencyPiece = Pick<CompetencyPiece, "kind" | "title" | "date">;

/**
 * A graded competency as a family sees it: its level (or "not enough"), what
 * the child does well, what they are working on next, and the pieces of work
 * it rests on. The points are the scorer's strengths and weaknesses with any
 * quoted span replaced by "…" (`stripQuotedSpans`); the child's own lines
 * (`quote`) are never sent. Without a level the lists are empty.
 */
export interface ParentGradedCompetency {
  key: string;
  label: string;
  status: "level" | "not_enough";
  /** Present only when `status` is "level": the effective level. */
  level?: number;
  strengths: string[];
  workingOn: string[];
  pieces: ParentCompetencyPiece[];
  /** Present only with a level, on a competency the framework gives a caveat (`Competency.note.family`). */
  note?: string;
}

/**
 * One area on the parent Reading & writing page: a graded area (Writing with
 * its traits), or a teacher-rated area with its rated parts.
 */
export type ParentCompetencyArea =
  | (ParentGradedCompetency & {
      /** A roll-up (Writing, Critical thinking): its parts in framework order, each with its own level and detail. */
      traits?: ParentGradedCompetency[];
    })
  | {
      key: string;
      label: string;
      status: "rated";
      /** The rated parts only, in framework order; never empty. */
      parts: ParentRatedPart[];
    };

export interface ParentCompetencies {
  enrolledGradeRank: number | null;
  /** The teacher-set write mode is voice, so typed pieces are dictated. */
  dictates: boolean;
  areas: ParentCompetencyArea[];
}

/** One graded row, key by key: nothing past the level, the stripped points and the pieces' title, kind and date. */
function parentGraded(row: CompetencyRow, framework: CompetencyFramework): ParentGradedCompetency {
  if (row.status !== "level" || row.level === null) {
    return { key: row.competency, label: row.label, status: "not_enough", strengths: [], workingOn: [], pieces: [] };
  }
  const note = competencyFor(framework, row.competency)?.note?.family;
  return {
    key: row.competency,
    label: row.label,
    status: "level",
    level: row.level,
    strengths: familyPoints(row.strengths),
    workingOn: familyPoints(row.weaknesses),
    // An "answers" piece is titled by its session, and a session's title is
    // generated from the child's first message, so a family sees a plain label.
    pieces: row.pieces.map((p): ParentCompetencyPiece => ({ kind: p.kind, title: p.kind === "answers" ? "Answers to the tutor" : p.title, date: p.date })),
    ...(note ? { note } : {}),
  };
}

/**
 * What a family sees of one framework: its top-level areas with the
 * effective level, so a teacher's override shows through, and Writing with
 * its traits. A graded area or trait with a level carries what the child
 * does well, what they are working on, and the pieces it rests on
 * (`parentGraded`). A competency the product collects no evidence for yet
 * (`none_yet`) is left out entirely: a "not enough" row for something the
 * app doesn't measure would read as the child's lack. A teacher-rated area
 * (Reading fluency) appears only once a teacher has rated at least one of
 * its parts, listing the rated parts with their ratings; unrated parts are
 * left out, and no note, rater or date is sent. Each object is built key by
 * key, so no quote, rationale, range, "not asked for" list, reason, override
 * note, rating note or model can ride along.
 */
export function parentCompetencyAreas(
  framework: CompetencyFramework,
  stored: readonly Doc<"competencyScores">[],
  enrolledGradeRank: number | null,
  ratings: readonly Doc<"competencyRatings">[] = [],
  dictates = false,
): ParentCompetencies {
  // A suggestion never reaches a family: dropped here, and never attached.
  const rows = buildCompetencyRows(framework, withoutSuggestions(stored), undefined, { stored: ratings });
  const areas: ParentCompetencyArea[] = [];
  for (const row of rows) {
    if (row.parent !== null || row.evidence === "none_yet") continue;
    const children = rows.filter((child) => child.parent === row.competency);
    if (row.evidence === "teacher") {
      const parts = children
        .filter((child) => child.rating !== null)
        .map((child): ParentRatedPart => ({
          key: child.competency,
          label: child.label,
          rating: child.rating as CompetencyRating,
        }));
      if (parts.length > 0) areas.push({ key: row.competency, label: row.label, status: "rated", parts });
      continue;
    }
    const area = parentGraded(row, framework);
    areas.push(
      children.length > 0
        ? {
            ...area,
            traits: children.filter((c) => c.evidence !== "none_yet").map((c) => parentGraded(c, framework)),
          }
        : area,
    );
  }
  return { enrolledGradeRank, dictates, areas };
}

/**
 * The family read of a scholar's competencies. The CALLER owns the access
 * check (`parents.childReadingWriting` runs `requireEnrolledGuardianChild`
 * first). No clock: the client dates the title from its own.
 */
export async function parentCompetencies(
  ctx: Pick<QueryCtx, "db">,
  scholar: Doc<"users">,
  frameworkKey = "humanities",
): Promise<ParentCompetencies> {
  const framework = frameworkFor(frameworkKey);
  const stored = await currentRows(ctx, scholar._id, framework.key);
  const ratings = await currentRatings(ctx, scholar._id, framework.key);
  return parentCompetencyAreas(
    framework,
    stored,
    enrolledGradeRank(scholar.gradeLevel),
    ratings,
    writeModeOf(scholar) === "voice",
  );
}

/**
 * Compact cells for the class matrix: status, effective level, and for a
 * no-data cell why (so the aide seed can say so), a teacher-rated cell's
 * rating (a parent's rated/proficient counts), plus when each scholar was
 * last scored and whether any of their rows came from an older version of the
 * framework (so the matrix knows who is due).
 */
export const forScholars = teacherQuery({
  args: { scholarIds: v.array(v.id("users")), framework: v.string() },
  handler: async (ctx, args) => {
    const requested = [...new Set(args.scholarIds)];
    if (requested.length > MAX_MATRIX_SCHOLARS) {
      throw new Error(`Select ${MAX_MATRIX_SCHOLARS} scholars or fewer.`);
    }
    const framework = frameworkFor(args.framework);
    const scholarIds = await filterToAccessibleScholars(ctx, ctx.user, requested);
    const scholars = [];
    for (const scholarId of scholarIds) {
      const stored = await currentRows(ctx, scholarId, framework.key);
      const ratings = await currentRatings(ctx, scholarId, framework.key);
      const scoredAts = stored.map((row) => row.scoredAt);
      scholars.push({
        scholarId,
        lastScoredAt: scoredAts.length > 0 ? Math.max(...scoredAts) : null,
        // A row a pass kept takes the new version, so this clears after one pass.
        outdated: stored.some((row) => row.frameworkVersion < framework.version),
        cells: buildCompetencyRows(framework, stored, undefined, { stored: ratings }, true).map((row) => ({
          competency: row.competency,
          status: row.status,
          level: row.level,
          noDataReason: row.noDataReason,
          notElicited: row.notElicited,
          rating: row.rating,
          ratingSummary: row.ratingSummary,
          // The cell shows it only while the part is unrated.
          suggestedRating: row.suggestion?.rating ?? null,
        })),
      });
    }
    return { framework: framework.key, scholars };
  },
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** Class days in MIN_SCHOOL_MONTHS_BETWEEN_SCORINGS school months, counting both scorings' days. */
const COMPARABLE_CLASS_DAYS = Math.ceil(MIN_SCHOOL_MONTHS_BETWEEN_SCORINGS * CLASS_DAYS_PER_SCHOOL_MONTH);

/**
 * The furthest back an earlier scoring is read: the cutoff search
 * (shared/schoolMonths.ts classDaysWindowStart) walks 400 days, and a
 * comparison over more than a school year says little about pace now.
 */
const FURTHEST_COMPARABLE_MS = 400 * DAY_MS;

/**
 * A scoring's level for pace, as the cell shows it: a teacher's override
 * when there is one (on a no-data row too), else the mean of the pass's
 * independent runs. The stored level is their median in half grades, the
 * noisier of the two: across 53 re-scorings of unchanged work (a copy of
 * prod, 2026-12-10) the median moved half a grade one time in three, the run
 * mean a sixth of a grade on average.
 */
function paceLevel(row: Doc<"competencyScores">): number | null {
  if (row.status === "suggestion") return null;
  if (row.override) return row.override.level;
  if (row.status !== "level") return null;
  if (row.runs && row.runs.length > 0) return row.runs.reduce((sum, run) => sum + run, 0) / row.runs.length;
  return typeof row.level === "number" ? row.level : null;
}

function withheldScoredPace(
  withheld: "no_history" | "few_parts",
  rest: Partial<ScoredPaceReading> = {},
): ScoredPaceReading {
  return {
    pace: null,
    withheld,
    learnedMonths: 0,
    schoolMonths: 0,
    fromAt: null,
    toAt: null,
    earliestAt: null,
    ...rest,
  };
}

/**
 * The Pace lens on the Reading & writing and Science pages, for one
 * scholar's scored levels (shared/paceLens.ts, scored levels). Each scored
 * part compares its current scoring with the latest earlier one made with the
 * same rubric (`rubricHash`: the scorer model, its runs and the ladder text)
 * at least MIN_SCHOOL_MONTHS_BETWEEN_SCORINGS school months before it, on the
 * class-day clock. A roll-up (Writing, Critical thinking) averages its parts'
 * paces once `rollupMin` of them have one, as its level averages their
 * levels. A part with no level now is left out: its cell shows no data.
 * Teacher-facing only; one scholar per query (hooks/usePerScholarQuery.ts).
 */
export const paceForScholar = teacherQuery({
  args: { scholarId: v.id("users"), framework: v.string() },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    const framework = frameworkFor(args.framework);
    const institutionId = await scholarInstitutionId(ctx, args.scholarId);
    const current = new Map(
      (await currentRows(ctx, args.scholarId, framework.key)).map((row) => [row.competency, row]),
    );
    // Only stored scorings are compared, so the clock is never asked for "now".
    const clock = new PaceClock(ctx, 0);
    const readings = new Map<string, ScoredPaceReading>();
    const scored = framework.competencies.filter((c) => !isTeacherRated(c));
    for (const competency of scored) {
      if (childrenOf(framework, competency.key).length > 0) continue;
      const now = current.get(competency.key);
      const nowLevel = now ? paceLevel(now) : null;
      if (!now || nowLevel === null) continue;
      const rubricHash = now.rubricHash;
      if (rubricHash === undefined) {
        readings.set(competency.key, withheldScoredPace("no_history"));
        continue;
      }
      // Scorings with this rubric that carry a level paceLevel can read: a
      // placed level, or a teacher's override (a suggestion has neither).
      const usable = (from: number, to: number) =>
        ctx.db
          .query("competencyScores")
          .withIndex("by_scholar_framework_competency", (q) =>
            q
              .eq("scholarId", args.scholarId)
              .eq("framework", framework.key)
              .eq("competency", competency.key)
              .gte("scoredAt", from)
              .lte("scoredAt", to),
          )
          .filter((q) =>
            q.and(
              q.eq(q.field("rubricHash"), rubricHash),
              q.or(q.eq(q.field("status"), "level"), q.neq(q.field("override"), undefined)),
            ),
          );
      // Everything at or before this is far enough back, so the newest one is the comparison.
      const cutoff = await clock.classDaysBackEnd(institutionId, now.scoredAt, COMPARABLE_CLASS_DAYS);
      const candidates =
        cutoff === null
          ? []
          : await usable(now.scoredAt - FURTHEST_COMPARABLE_MS, cutoff).order("desc").take(5);
      let reading: ScoredPaceReading | null = null;
      for (const then of candidates) {
        const thenLevel = paceLevel(then);
        if (thenLevel === null) continue;
        const schoolMonths = await clock.schoolMonthsBetween(institutionId, then.scoredAt, now.scoredAt);
        const learnedMonths = (nowLevel - thenLevel) * SCHOOL_MONTHS_PER_GRADE;
        reading = {
          pace: Math.max(0, learnedMonths) / schoolMonths,
          withheld: null,
          learnedMonths,
          schoolMonths,
          fromAt: then.scoredAt,
          toAt: now.scoredAt,
          earliestAt: null,
        };
        break;
      }
      if (!reading) {
        const first = await usable(0, now.scoredAt).order("asc").first();
        reading = withheldScoredPace("no_history", { earliestAt: first?.scoredAt ?? now.scoredAt });
      }
      readings.set(competency.key, reading);
    }
    for (const parent of scored) {
      const parts = childrenOf(framework, parent.key)
        .map((child) => readings.get(child.key))
        .filter((reading): reading is ScoredPaceReading => reading !== undefined);
      if (parts.length === 0) continue;
      const paced = parts.filter((reading) => reading.withheld === null && reading.schoolMonths > 0);
      const need = parent.rollupMin ?? 1;
      if (paced.length === 0) {
        const firsts = parts.map((r) => r.earliestAt).filter((at): at is number => at !== null);
        readings.set(
          parent.key,
          withheldScoredPace("no_history", { earliestAt: firsts.length > 0 ? Math.min(...firsts) : null }),
        );
        continue;
      }
      if (paced.length < need) {
        readings.set(parent.key, withheldScoredPace("few_parts", { parts: { have: paced.length, need } }));
        continue;
      }
      // The parts' own rates, before each is floored at 0, so a part that
      // read a little lower offsets one that read a little higher.
      const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
      readings.set(parent.key, {
        pace: Math.max(0, mean(paced.map((r) => r.learnedMonths / r.schoolMonths))),
        withheld: null,
        learnedMonths: mean(paced.map((r) => r.learnedMonths)),
        schoolMonths: mean(paced.map((r) => r.schoolMonths)),
        fromAt: null,
        toAt: null,
        earliestAt: null,
        parts: { have: paced.length, need },
      });
    }
    return [...readings].map(([competency, reading]) => ({ competency, reading }));
  },
});

/** Ask for a fresh scoring pass. Refused within RESCORE_DEBOUNCE_MS of the last. */
export const requestScore = teacherMutation({
  args: { scholarId: v.id("users"), framework: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    const framework = frameworkFor(args.framework ?? "humanities");
    const stored = await currentRows(ctx, args.scholarId, framework.key);
    const lastScoredAt = stored.length > 0 ? Math.max(...stored.map((row) => row.scoredAt)) : null;
    const now = Date.now();
    if (lastScoredAt !== null && now - lastScoredAt < RESCORE_DEBOUNCE_MS) {
      return {
        scheduled: false as const,
        reason: "Scored a few minutes ago. Try again in a little while.",
        lastScoredAt,
      };
    }
    await ctx.scheduler.runAfter(0, internal.competencyScoring.scoreScholar, {
      scholarId: args.scholarId,
      framework: framework.key,
    });
    return { scheduled: true as const, lastScoredAt };
  },
});

/** Set (or with `level: null`, clear) a teacher's level on a current row. */
export const setOverride = teacherMutation({
  args: {
    scoreId: v.id("competencyScores"),
    level: v.union(v.number(), v.null()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.scoreId);
    if (!row) throw new ConvexError("That score no longer exists.");
    await requireActiveScholarAccess(ctx, ctx.user, row.scholarId);
    if (row.isSuperseded) {
      throw new ConvexError("That score has been replaced by a newer one. Refresh and try again.");
    }
    if (args.level === null) {
      await ctx.db.patch(row._id, { override: undefined });
      return null;
    }
    if (!isHalfGrade(args.level)) {
      throw new ConvexError("A level is a half grade from K (0) to 9.");
    }
    const note = args.note?.trim();
    await ctx.db.patch(row._id, {
      override: {
        level: args.level,
        ...(note ? { note: note.slice(0, 500) } : {}),
        byUserId: ctx.user._id,
        at: Date.now(),
      },
    });
    return null;
  },
});

/**
 * Set (or with `rating: null`, clear) a teacher's rating of a teacher-rated
 * competency. A new rating supersedes the current one (history kept); a clear
 * supersedes it with no new current row.
 */
export const setRating = teacherMutation({
  args: {
    scholarId: v.id("users"),
    framework: v.string(),
    competency: v.string(),
    rating: v.union(ratingValidator, v.null()),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    const framework = frameworkFor(args.framework);
    const competency = competencyFor(framework, args.competency);
    if (!competency || !isTeacherRated(competency) || childrenOf(framework, competency.key).length > 0) {
      throw new ConvexError("That competency isn't rated by teachers.");
    }
    const previous = (await currentRatings(ctx, args.scholarId, framework.key)).filter(
      (row) => row.competency === competency.key,
    );
    for (const row of previous) await ctx.db.patch(row._id, { isSuperseded: true });
    if (args.rating === null) return null;
    const scholar = await ctx.db.get(args.scholarId);
    const note = args.note?.trim();
    await ctx.db.insert("competencyRatings", {
      scholarId: args.scholarId,
      ...(scholar?.institutionId ? { institutionId: scholar.institutionId } : {}),
      framework: framework.key,
      competency: competency.key,
      rating: args.rating,
      ...(note ? { note: note.slice(0, 500) } : {}),
      ratedBy: ctx.user._id,
      ratedAt: Date.now(),
      isSuperseded: false,
    });
    return null;
  },
});

// ── Internal: the scorer's read and write ───────────────────────────────────

/** The current pass's fingerprint, so an unchanged scholar can be skipped. */
export const currentPass = internalQuery({
  args: { scholarId: v.id("users"), framework: v.string() },
  handler: async (ctx, args) => {
    const stored = await currentRows(ctx, args.scholarId, args.framework);
    if (stored.length === 0) return null;
    // Rows from different passes (some held or kept) read as no single
    // pass, so the next pass never skips on them.
    const oneHash = stored.every((row) => row.evidenceHash === stored[0].evidenceHash);
    return {
      evidenceHash: oneHash ? stored[0].evidenceHash : "",
      frameworkVersion: stored[0].frameworkVersion,
      scoredAt: Math.max(...stored.map((row) => row.scoredAt)),
    };
  },
});

/**
 * What the scorer carries forward from: the current rows (with the fields
 * lib/competencyCarry.ts reads, plus level for the pass's report) and the
 * stored fit verdicts.
 */
export const passState = internalQuery({
  args: { scholarId: v.id("users"), framework: v.string() },
  handler: async (ctx, args) => {
    const rows = await currentRows(ctx, args.scholarId, args.framework);
    const verdicts = await ctx.db
      .query("competencyFitVerdicts")
      .withIndex("by_scholar_framework", (q) => q.eq("scholarId", args.scholarId).eq("framework", args.framework))
      .collect();
    return {
      rows: rows.map((row) => ({
        _id: row._id,
        competency: row.competency,
        status: row.status,
        ...(row.noDataReason ? { noDataReason: row.noDataReason } : {}),
        ...(row.suggestedRating ? { suggestedRating: row.suggestedRating } : {}),
        level: row.level ?? null,
        notElicited: row.notElicited,
        pieces: row.pieces,
        scoredAt: row.scoredAt,
        ...(row.rubricHash !== undefined ? { rubricHash: row.rubricHash } : {}),
      })),
      verdicts: verdicts.map((doc) => ({ pieceKey: doc.pieceKey, contentHash: doc.contentHash, verdicts: doc.verdicts })),
    };
  },
});

const verdictValidator = v.object({
  competency: v.string(),
  rubricHash: v.string(),
  fit: v.boolean(),
  source: v.union(v.literal("model"), v.literal("seeded")),
  at: v.number(),
});

/**
 * Store the fit verdicts for the pieces a pass read: one row per piece,
 * replaced whole. Rows for pieces no longer in the evidence are deleted.
 */
export const recordFitVerdicts = internalMutation({
  args: {
    scholarId: v.id("users"),
    institutionId: v.optional(v.id("institutions")),
    framework: v.string(),
    pieces: v.array(v.object({ pieceKey: v.string(), contentHash: v.string(), verdicts: v.array(verdictValidator) })),
    at: v.number(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("competencyFitVerdicts")
      .withIndex("by_scholar_framework", (q) => q.eq("scholarId", args.scholarId).eq("framework", args.framework))
      .collect();
    const byKey = new Map(existing.map((doc) => [doc.pieceKey, doc]));
    const live = new Set(args.pieces.map((p) => p.pieceKey));
    for (const doc of existing) if (!live.has(doc.pieceKey)) await ctx.db.delete(doc._id);
    for (const piece of args.pieces) {
      const doc = byKey.get(piece.pieceKey);
      if (doc) {
        await ctx.db.patch(doc._id, {
          contentHash: piece.contentHash,
          verdicts: piece.verdicts,
          updatedAt: args.at,
          ...(args.institutionId ? { institutionId: args.institutionId } : {}),
        });
      } else {
        await ctx.db.insert("competencyFitVerdicts", {
          scholarId: args.scholarId,
          ...(args.institutionId ? { institutionId: args.institutionId } : {}),
          framework: args.framework,
          pieceKey: piece.pieceKey,
          contentHash: piece.contentHash,
          verdicts: piece.verdicts,
          updatedAt: args.at,
        });
      }
    }
    return { stored: args.pieces.length };
  },
});

const scoreRowValidator = v.object({
  competency: v.string(),
  status: v.union(v.literal("level"), v.literal("no_data"), v.literal("suggestion")),
  suggestedRating: v.optional(ratingValidator),
  level: v.optional(v.number()),
  low: v.optional(v.number()),
  high: v.optional(v.number()),
  runs: v.optional(v.array(v.number())),
  strengths: v.array(strengthValidator),
  weaknesses: v.array(pointValidator),
  rationale: v.optional(v.string()),
  notElicited: v.array(v.string()),
  noDataReason: v.optional(
    v.union(v.literal("no_pieces"), v.literal("too_few_pieces"), v.literal("not_elicited")),
  ),
  pieces: v.array(pieceValidator),
  rubricHash: v.optional(v.string()),
  model: v.string(),
});

/**
 * Write one pass: supersede the current rows, insert the new ones. A
 * teacher's override carries onto the new row for the same competency — it
 * stands until a teacher clears it.
 */
export const recordPass = internalMutation({
  args: {
    scholarId: v.id("users"),
    institutionId: v.optional(v.id("institutions")),
    framework: v.string(),
    frameworkVersion: v.number(),
    evidenceHash: v.string(),
    scoredAt: v.number(),
    rows: v.array(scoreRowValidator),
    // Current rows the pass kept as they are (lib/competencyCarry.ts →
    // keepsRow): never superseded; only their bookkeeping is brought up to
    // date (this pass's hash and version, the rubric hash, the pieces'
    // content hashes), so the next unchanged pass skips. Level, words,
    // scoredAt and any override stay.
    // Current rows held as they are (a fit question went unanswered): not
    // superseded; only the pass hash changes, never level, words or pieces.
    hold: v.optional(v.array(v.id("competencyScores"))),
    // The current rows the pass read before scoring (passState). When they
    // have changed since, another pass wrote first: its rows stand and this
    // pass writes nothing, since its keep and hold lists name rows that are
    // gone and would leave a part with no row. Two passes overlap when a
    // teacher's Update scores meets the monthly run or another teacher's click.
    snapshot: v.optional(v.array(v.id("competencyScores"))),
    keep: v.optional(
      v.array(
        v.object({
          scoreId: v.id("competencyScores"),
          rubricHash: v.optional(v.string()),
          pieces: v.optional(v.array(pieceValidator)),
        }),
      ),
    ),
  },
  handler: async (ctx, args) => {
    const previous = await currentRows(ctx, args.scholarId, args.framework);
    if (args.snapshot) {
      const read = new Set(args.snapshot);
      if (previous.length !== read.size || previous.some((row) => !read.has(row._id))) {
        return { superseded: 0, inserted: 0, kept: 0, held: 0, stale: true as const };
      }
    }
    const keep = new Map((args.keep ?? []).map((k) => [k.scoreId, k]));
    const overrides = new Map(
      previous.filter((row) => row.override).map((row) => [row.competency, row.override]),
    );
    let keptCount = 0;
    const held = new Set(args.hold ?? []);
    for (const row of previous) {
      if (held.has(row._id)) {
        // Only the pass hash, so the next pass asks the open questions again.
        await ctx.db.patch(row._id, { evidenceHash: args.evidenceHash });
        continue;
      }
      const kept = keep.get(row._id);
      if (kept) keptCount += 1;
      if (kept) {
        await ctx.db.patch(row._id, {
          evidenceHash: args.evidenceHash,
          frameworkVersion: args.frameworkVersion,
          ...(kept.rubricHash !== undefined ? { rubricHash: kept.rubricHash } : {}),
          ...(kept.pieces ? { pieces: kept.pieces } : {}),
        });
      } else {
        await ctx.db.patch(row._id, { isSuperseded: true });
      }
    }
    for (const row of args.rows) {
      const override = overrides.get(row.competency);
      await ctx.db.insert("competencyScores", {
        scholarId: args.scholarId,
        ...(args.institutionId ? { institutionId: args.institutionId } : {}),
        framework: args.framework,
        frameworkVersion: args.frameworkVersion,
        evidenceHash: args.evidenceHash,
        scoredAt: args.scoredAt,
        isSuperseded: false,
        pieceCount: row.pieces.length,
        ...row,
        ...(override ? { override } : {}),
      });
    }
    const heldCount = previous.filter((row) => held.has(row._id)).length;
    return {
      superseded: previous.length - keptCount - heldCount,
      inserted: args.rows.length,
      kept: keptCount,
      held: heldCount,
    };
  },
});
