import { v } from "convex/values";
import {
  authedQuery,
  scholarAdminMutation,
  scholarAdminQuery,
  teacherMutation,
  teacherQuery,
} from "./lib/customFunctions";
import { internalQuery, internalMutation } from "./_generated/server";
import {
  isNonTeachingOperationsRole,
  isScholarAdminRole,
} from "./lib/roles";
import { requireScholarAdminOrSelf } from "./lib/auth";
import {
  requireActiveScholarAccess,
  requireScholarsAccessible,
  filterToAccessibleScholars,
} from "./lib/access";
import {
  isValidReadingLevel,
  legacyPreReaderSplit,
  readLevelOf,
  readLevelValidator,
  talkLevelOf,
  writeModeOf,
  writeModeValidator,
  type ReadLevel,
  type WriteMode,
} from "./lib/readingLevels";
import { scholarHasPasswordCredential } from "./lib/scholarCredential";
import { underscoreUsername } from "./lib/username";
import { isValidGradeLevel } from "./lib/standardStrand";
import {
  resolveInstitutionLens,
  scholarIdsInLens,
} from "./lib/institutionLens";
import {
  latestObserverReads,
  type ObserverRead,
  type ObserverReadRow,
} from "./lib/rosterPulse";
import { timeZoneForInstitution } from "./lib/institutionTime";
import { dayStartForTimezone } from "../shared/institutionDay";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { hasScholarMembership } from "./lib/scholarEnrollment";
import { dropPendingScholarLines } from "./slackNotifications";
import { applyEnrollmentStanding } from "./users";
import { isIsoCalendarDate } from "../shared/scholarWithdrawal";

/**
 * Resolve a scholar URL slug → its non-sensitive header identity. The slug is normally the
 * friendly username (a `by_username` indexed point read), but we ALSO fall back
 * to a raw user id (via `normalizeId`, which never throws) so resolution is
 * total. That matters because the per-scholar detail fires this in PARALLEL with
 * the (heavier) roster query (`users.listScholars`): on a cold deep-link the
 * detail resolves before the roster's username map is ready, so a URL the layout
 * builds in that window (e.g. clicking a sub-tab) can still carry the raw id —
 * which must resolve, not 404. Returning the `username` lets the layout emit the
 * friendly URL for the selected scholar even before the roster loads. Returns
 * null for an unknown slug or a non-scholar.
 */
export const resolveSlug = scholarAdminQuery({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    // Prefer the username (the canonical, friendly URL form).
    let u = await ctx.db
      .query("users")
      .withIndex("by_username", (q) => q.eq("username", slug))
      .first();
    // Fall back to a raw user id. normalizeId returns null (never throws) for a
    // non-id string, so a stray username miss can't error.
    if (!u) {
      const id = ctx.db.normalizeId("users", slug);
      if (id) u = await ctx.db.get(id);
    }
    // Stale-link fallback, in the SAME direction as the migration: a handful of
    // scholars were created before usernames rejected spaces, and
    // `migrations.normalizeSpacedUsernames` rewrote those to the underscore
    // form. A bookmark or Slack link minted before that carries the spaced name
    // (arriving here decoded from `%20`), which no longer matches any username —
    // so retry the underscore form the migration would have produced. This is
    // the exact inverse of the rename, never a guess: we do NOT map underscores
    // BACK to spaces, because `_` and `-` are legitimate username characters and
    // that direction is ambiguous (slug `mary-jane_doe` would match a different
    // scholar named `mary jane doe`).
    if (!u && /\s/.test(slug)) {
      const underscored = underscoreUsername(slug);
      if (underscored && underscored !== slug) {
        u = await ctx.db
          .query("users")
          .withIndex("by_username", (q) => q.eq("username", underscored))
          .first();
      }
    }
    if (!u || !(await hasScholarMembership(ctx, u._id))) return null;
    // Institution boundary. `scholarAdminQuery` checks ROLE only, so without
    // this a teacher at school A could resolve a scholar at school B and read
    // back their raw user id + username — the enumeration oracle every other
    // scholar-keyed query in this file already closes with the access helpers.
    // Use the FILTERING form: an out-of-context slug should look indistinguish-
    // able from a nonexistent one (null), not raise.
    const [accessible] = await filterToAccessibleScholars(ctx, ctx.user, [u._id]);
    if (!accessible) return null;
    return {
      id: u._id,
      username: u.username ?? null,
      name: u.name ?? null,
      image: u.image ?? null,
      enrollmentStanding: u.enrollmentStanding ?? "enrolled",
    };
  },
});

/**
 * Get a scholar's profile with stats.
 * Topics and suggestions have been replaced by masteryObservations and seeds.
 */
export const getProfile = authedQuery({
  args: { scholarId: v.id("users") },
  handler: async (ctx, args) => {
    // Non-sensitive (identity + counts) → operations staff is allowed here too.
    const isScholarAdmin = await requireScholarAdminOrSelf(
      ctx,
      ctx.user,
      args.scholarId,
    );
    // Boundary: a staff caller may only read a scholar in their active
    // context (their institution). Self-reads bypass. No-op until enforcement
    // is enabled. See convex/lib/access.ts.
    if (isScholarAdmin) {
      await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    }

    // Reading level is a sensitive measurement operations staff must not see —
    // stripped from the operations staff roster (users.listScholars) and the UI,
    // so redact it on this direct-read path as well.
    const redactReadingLevel = isNonTeachingOperationsRole(ctx.user.role);

    const scholar = await ctx.db.get(args.scholarId);
    if (!scholar || !(await hasScholarMembership(ctx, args.scholarId))) {
      throw new Error("Scholar not found");
    }

    // Get project stats
    const sessions = (await ctx.db
      .query("sessions")
      .withIndex("by_user", (q) => q.eq("userId", args.scholarId))
      .collect())
      // Offline projects (scanned-deliverable containers) and test-drive
      // dry-runs aren't real chat sessions — keep them out of the stats.
      .filter((p) => !p.isOffline && !p.isTestDrive);
    // No message total (TRA-655): it meant reading every message the scholar
    // ever sent, on every scholar page and again on each new message. The
    // session list keeps its per-session counts.

    // Count mastery observations (replaces topicCount)
    const observations = await ctx.db
      .query("masteryObservations")
      .withIndex("by_scholar_current", (q) =>
        q.eq("scholarId", args.scholarId).eq("isSuperseded", false)
      )
      .collect();

    // Whether a stored PIN exists — drives "Create PIN" vs "Reset PIN" on the
    // profile's Account card, matching the roster (users.listScholars). Boolean
    // only, non-sensitive (operations-staff-safe). See lib/scholarCredential.ts.
    const hasCredential = await scholarHasPasswordCredential(
      ctx,
      args.scholarId,
    );

    return {
      scholar: {
        id: scholar._id,
        name: scholar.name,
        username: scholar.username ?? null,
        image: scholar.image,
        hasCredential,
        dateOfBirth: scholar.dateOfBirth ?? null,
        // Chronological grade notch (Knowledge Tree). Roster info, not a
        // measurement — not redacted from operations staff.
        gradeLevel: scholar.gradeLevel ?? null,
        // Staff-only, and NOT returned on a self-read: a scholar opening their
        // own profile must not find staff's note about them in their own
        // record. Gated on the CALLER'S ROLE, not on `isScholarAdmin` — that
        // flag comes from canUserAccessScholar, which grants a scholar access
        // to themselves, so it is true on exactly the self-read this must
        // exclude (caught by scholarPronounsField.test.ts).
        pronouns: isScholarAdminRole(ctx.user.role)
          ? (scholar.pronouns ?? null)
          : null,
        enrollmentStanding: scholar.enrollmentStanding ?? "enrolled",
        // ISO date the scholar left the school; null = a current scholar.
        withdrawnOn: scholar.withdrawnOn ?? null,
        externalSchoolName: scholar.externalSchoolName ?? null,
        // Which institution (school) the scholar belongs to. Roster info, not
        // a measurement — operations staff manage it. See convex/institutions.ts.
        institutionId: scholar.institutionId ?? null,
        // TALK level. A legacy "pre-reader" reads as K here (its listener half
        // is `readLevel` below) so no client ever sees the retired value.
        readingLevel: redactReadingLevel
          ? null
          : talkLevelOf(scholar.readingLevel),
        // READ and WRITE levels (TRA-503), resolved with their defaults. Same
        // sensitivity as the talk level, so the same redaction.
        readLevel: redactReadingLevel ? null : readLevelOf(scholar),
        writeMode: redactReadingLevel ? null : writeModeOf(scholar),
        ttsEnabled: scholar.ttsEnabled ?? true,
        sttEnabled: scholar.sttEnabled ?? true,
        createdAt: scholar._creationTime,
      },
      stats: {
        sessionCount: sessions.length,
        observationCount: observations.length,
      },
    };
  },
});

/**
 * Update a scholar's TALK level — `users.readingLevel` (teachers only).
 *
 * A scholar still carrying the legacy "pre-reader" value keeps its listener
 * half: the read level is materialized as `listener` in the same write, so
 * changing talk before the migration has run never drops voice-first. That
 * implicit half gets NO history row, on purpose (same rule as
 * `migrations:splitPreReaderLevels`): it is a change of representation, not a
 * new human ruling, and the history row that set "pre-reader" already records
 * it. A fresh row would date the listener as ratified today.
 */
export const updateReadingLevel = teacherMutation({
  args: {
    scholarId: v.id("users"),
    readingLevel: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    if (args.readingLevel !== null && !isValidReadingLevel(args.readingLevel)) {
      throw new Error(
        "Invalid talk level. Use K, a grade like 3 or 5.4, or college. For a scholar who can't read yet, set read to listener.",
      );
    }

    const scholar = await ctx.db.get(args.scholarId);
    if (!scholar || !(await hasScholarMembership(ctx, args.scholarId))) {
      throw new Error("Scholar not found");
    }

    const legacy = legacyPreReaderSplit(scholar);
    await ctx.db.patch(args.scholarId, {
      ...(legacy ? { readLevel: legacy.readLevel } : {}),
      readingLevel: args.readingLevel ?? undefined,
    });
    if (args.readingLevel !== null) {
      await ctx.db.insert("readingLevelHistory", {
        scholarId: args.scholarId,
        dimension: "talk",
        level: args.readingLevel,
        source: "teacher",
        changedBy: ctx.user._id,
      });
    }
  },
});

/**
 * Write a scholar's READ level and/or WRITE mode, recording each change in
 * `readingLevelHistory` under its dimension. Shared by the teacher profile
 * mutations below and the staff aide's tool (`teacherAide`), so every path
 * records history the same way. `null` clears a level back to its default
 * (reader / own). Callers have already checked access.
 *
 * Teacher-only by construction: there is no internal or observer variant. A
 * machine may SUGGEST a read level (Mentava), never set one.
 */
export async function writeReadWriteLevels(
  ctx: MutationCtx,
  args: {
    scholarId: Id<"users">;
    changedBy: Id<"users">;
    readLevel?: ReadLevel | null;
    writeMode?: "own" | "voice" | null;
  },
): Promise<void> {
  const scholar = await ctx.db.get(args.scholarId);
  if (!scholar || !(await hasScholarMembership(ctx, args.scholarId))) {
    throw new Error("Scholar not found");
  }
  const patch: Partial<Doc<"users">> = {};
  const history: { dimension: "read" | "write"; level: string }[] = [];
  if (args.readLevel !== undefined) {
    // A legacy "pre-reader" talk value is the listener half being edited
    // now — split it so the talk half survives as K. No talk history row for
    // that implicit half: the row that set "pre-reader" already reads as
    // talk K (`talkLevelOf`) and keeps its original ratification date.
    const legacy = legacyPreReaderSplit(scholar);
    if (legacy) patch.readingLevel = legacy.readingLevel;
    patch.readLevel = args.readLevel ?? undefined;
    if (args.readLevel !== null) {
      history.push({ dimension: "read", level: args.readLevel });
    }
  }
  if (args.writeMode !== undefined) {
    patch.writeMode = args.writeMode ?? undefined;
    if (args.writeMode !== null) {
      history.push({ dimension: "write", level: args.writeMode });
    }
  }
  if (Object.keys(patch).length === 0) return;
  await ctx.db.patch(args.scholarId, patch);
  for (const row of history) {
    await ctx.db.insert("readingLevelHistory", {
      scholarId: args.scholarId,
      dimension: row.dimension,
      level: row.level,
      source: "teacher",
      changedBy: args.changedBy,
    });
  }
}

/**
 * Set a scholar's READ level — listener | beginner | reader (teachers only).
 * `null` clears it back to the default, reader.
 */
export const updateReadLevel = teacherMutation({
  args: {
    scholarId: v.id("users"),
    readLevel: v.union(readLevelValidator, v.null()),
  },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    await writeReadWriteLevels(ctx, {
      scholarId: args.scholarId,
      changedBy: ctx.user._id,
      readLevel: args.readLevel,
    });
  },
});

/**
 * Set a scholar's WRITE mode — own | voice (teachers only). `null` clears it
 * back to the default, own.
 */
export const updateWriteMode = teacherMutation({
  args: {
    scholarId: v.id("users"),
    writeMode: v.union(writeModeValidator, v.null()),
  },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    await writeReadWriteLevels(ctx, {
      scholarId: args.scholarId,
      changedBy: ctx.user._id,
      writeMode: args.writeMode,
    });
  },
});

/**
 * Internal: set a scholar's CHRONOLOGICAL grade-level notch (users.gradeLevel).
 * Exists for CLI/admin backfills (`npx convex run`), since the teacher-facing
 * setter (users.adminUpdateScholarProfile) requires an auth identity the CLI
 * doesn't carry. Pass null to clear. See convex/acceleration.ts for the notch.
 */
export const setGradeLevelInternal = internalMutation({
  args: {
    scholarId: v.id("users"),
    gradeLevel: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    if (args.gradeLevel !== null && !isValidGradeLevel(args.gradeLevel)) {
      throw new Error("Invalid grade level");
    }
    const scholar = await ctx.db.get(args.scholarId);
    if (!scholar || !(await hasScholarMembership(ctx, args.scholarId))) {
      throw new Error("Scholar not found");
    }
    await ctx.db.patch(args.scholarId, {
      gradeLevel: args.gradeLevel ?? undefined,
    });
  },
});

async function setWithdrawalCore(
  ctx: MutationCtx,
  scholarId: Id<"users">,
  withdrawnOn: string | null,
) {
  const scholar = await ctx.db.get(scholarId);
  if (!scholar || scholar.role !== "scholar") {
    throw new Error("Scholar not found");
  }
  if (withdrawnOn !== null && !isIsoCalendarDate(withdrawnOn)) {
    throw new Error("Withdrawal date must be a date like 2026-11-14.");
  }
  await ctx.db.patch(scholarId, { withdrawnOn: withdrawnOn ?? undefined });
  // A withdrawn scholar leaves staff roundups; drop lines already queued
  // about them so a pending activity update doesn't still name them.
  if (withdrawnOn !== null) await dropPendingScholarLines(ctx, scholarId);
  return { scholarId, withdrawnOn };
}

/**
 * Mark a scholar as withdrawn (left the school) on a date, or undo it with
 * `withdrawnOn: null`. Nothing is deleted: the scholar's sessions, records and
 * forms stay readable to staff. A withdrawn scholar just leaves current-scholar
 * lists (see users.withdrawnOn in schema.ts). Same gate as the rest of the
 * profile's account details: scholar admins, within their own school.
 */
export const setWithdrawal = scholarAdminMutation({
  args: {
    scholarId: v.id("users"),
    withdrawnOn: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    return setWithdrawalCore(ctx, args.scholarId, args.withdrawnOn);
  },
});

/**
 * CLI twin for operator corrections (the setEnrollmentStandingInternal
 * pattern). Usage:
 *   npx convex run scholars:setWithdrawalInternal
 *     '{"scholarId":"<id>","withdrawnOn":"2026-11-14"}'
 */
export const setWithdrawalInternal = internalMutation({
  args: {
    scholarId: v.id("users"),
    withdrawnOn: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) =>
    setWithdrawalCore(ctx, args.scholarId, args.withdrawnOn),
});

/**
 * Internal: correct a scholar's enrollment standing from the CLI.
 *
 * Extended Education boundaries key off this field, so legacy scholars must be
 * explicitly marked before enrolled-only rosters and agents can exclude them.
 * "visitor" marks a child visiting, not enrolled (lib/enrollmentStanding.ts).
 */
export const setEnrollmentStandingInternal = internalMutation({
  args: {
    scholarId: v.id("users"),
    enrollmentStanding: v.union(
      v.literal("enrolled"),
      v.literal("program_guest"),
      v.literal("visitor"),
    ),
  },
  handler: async (ctx, args) => {
    const scholar = await ctx.db.get(args.scholarId);
    if (!scholar || !(await hasScholarMembership(ctx, args.scholarId))) {
      throw new Error("Scholar not found");
    }
    // Same checks and side effects as the admin control (users.ts).
    await applyEnrollmentStanding(ctx, scholar, args.enrollmentStanding);
    return {
      scholarId: args.scholarId,
      enrollmentStanding: args.enrollmentStanding,
    };
  },
});

/**
 * Internal query to get a scholar's user record (for observer).
 */
export const getInternal = internalQuery({
  args: { scholarId: v.id("users") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.scholarId);
  },
});

/**
 * Fan-out bound for `levelSignalsForScholars`. Over this, throw rather than
 * truncate — a silently short roster on a projected board is a wrong number.
 */
export const LEVEL_SIGNALS_MAX_SCHOLARS = 60;

/** One scholar's level signals. See `levelSignalsForScholars` for the contract. */
export interface LevelSignalRow {
  scholarId: Id<"users">;
  /** The human-ratified setting the tutor acts on. */
  confirmed: {
    /** The TALK level (never the legacy "pre-reader"). */
    level: string | null;
    /** The READ level; `listener` runs the tutor voice first. */
    readLevel: ReadLevel;
    /** The WRITE mode; `voice` means they dictate (TRA-514). */
    writeMode: WriteMode;
    /** When a human last ratified this exact value; null if unrecorded. */
    setAt: number | null;
    setBy: "teacher" | "observer" | null;
  };
}

/**
 * Get the scholar's CONFIRMED reading-level history (teachers only).
 *
 * Every row here is a human-ratified transition — a teacher setting the level
 * (`source: "observer"` rows are legacy: before TRA-513 a teacher could accept
 * the writing estimate into the talk level). Machine estimates are deliberately NOT written
 * to this table: it is the record of settings the system acted on, and mixing
 * unratified guesses in would make existing consumers plot guesses as decisions.
 *
 * TALK rows only (TRA-503): every consumer plots this as a grade trend, and a
 * read or write row ("listener", "voice") is not a point on that line. The
 * read/write rows stay in the table as the record of who set them.
 */
export const getReadingLevelHistory = teacherQuery({
  args: { scholarId: v.id("users") },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    const history = await ctx.db
      .query("readingLevelHistory")
      .withIndex("by_scholar", (q) => q.eq("scholarId", args.scholarId))
      .order("desc")
      .collect();
    return history.filter(isTalkHistoryRow);
  },
});

/** A history row about the TALK level (rows written before TRA-503 have no dimension). */
function isTalkHistoryRow(row: Doc<"readingLevelHistory">): boolean {
  return row.dimension === undefined || row.dimension === "talk";
}

/**
 * Weekly board read model for a scholar's **level signals**, roster-shaped.
 *
 * `confirmed` is the human-ratified SETTING the system acts on. It is rendered
 * into the tutor's prompt as the TALK level; `readLevel: "listener"` switches
 * the tutor to voice-first delivery. A teacher owns both. `setAt` is when a
 * human last ratified it (from `readingLevelHistory`), NOT when anything was
 * measured.
 *
 * Deliberately NOT returned:
 *  • Any reading-COMPREHENSION claim. No reception evidence exists anywhere in
 *    this system, so there is no honest number to render.
 *  • The mechanical writing trend — that is a separate instrument
 *    (`lib/readingTrend.ts`: Flesch–Kincaid over 90 days of typed messages in
 *    seven-day buckets). Two instruments, kept legibly distinct, never merged.
 *
 * Tenancy: `teacherQuery` checks ROLE only, so the handler gates every requested
 * id through `requireScholarsAccessible`. Fan-out is bounded; over the cap this
 * throws rather than silently truncating a roster.
 */
export const levelSignalsForScholars = teacherQuery({
  args: { scholarIds: v.array(v.id("users")) },
  handler: async (ctx, args) => {
    const unique = Array.from(new Set(args.scholarIds));
    if (unique.length > LEVEL_SIGNALS_MAX_SCHOLARS) {
      throw new Error(
        `Too many scholars requested (${unique.length} > ${LEVEL_SIGNALS_MAX_SCHOLARS}). Page the roster.`,
      );
    }
    await requireScholarsAccessible(ctx, ctx.user, unique);

    // The reading level is a sensitive measurement operations staff must not
    // see — same boundary the scholar profile enforces.
    if (isNonTeachingOperationsRole(ctx.user.role)) {
      throw new Error("Forbidden: reading level is not visible to this role");
    }

    const now = Date.now();
    const rows: LevelSignalRow[] = [];
    for (const scholarId of unique) {
      const scholar = await ctx.db.get(scholarId);
      if (!scholar || !(await hasScholarMembership(ctx, scholarId))) continue;

      // The latest TALK ratification (read/write rows share the table). A
      // scholar's history is a handful of rows, so filtering in memory is fine.
      const ratified =
        (
          await ctx.db
            .query("readingLevelHistory")
            .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
            .order("desc")
            .collect()
        ).find(isTalkHistoryRow) ?? null;

      const confirmedLevel = scholar.readingLevel ?? null;
      const ratifiedMatches =
        ratified !== null &&
        talkLevelOf(ratified.level) === talkLevelOf(confirmedLevel);

      rows.push({
        scholarId,
        confirmed: {
          level: talkLevelOf(confirmedLevel),
          readLevel: readLevelOf(scholar),
          writeMode: writeModeOf(scholar),
          // Only meaningful when the latest history row matches the live value;
          // a level set before this table existed has no ratification record.
          // Compared as TALK levels, so a migrated scholar (live "K") keeps the
          // date of the human ratification that set "pre-reader".
          setAt: ratifiedMatches && ratified ? ratified._creationTime : null,
          setBy: ratifiedMatches && ratified ? ratified.source : null,
        },
      });
    }

    return { now, rows };
  },
});

/**
 * Toggle TTS or STT for a scholar (teachers only).
 */
export const updateAudioSettings = teacherMutation({
  args: {
    scholarId: v.id("users"),
    ttsEnabled: v.optional(v.boolean()),
    sttEnabled: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireActiveScholarAccess(ctx, ctx.user, args.scholarId);
    const scholar = await ctx.db.get(args.scholarId);
    if (!scholar || !(await hasScholarMembership(ctx, args.scholarId))) {
      throw new Error("Scholar not found");
    }
    const patch: Record<string, boolean> = {};
    if (args.ttsEnabled !== undefined) patch.ttsEnabled = args.ttsEnabled;
    if (args.sttEnabled !== undefined) patch.sttEnabled = args.sttEnabled;
    if (Object.keys(patch).length > 0) {
      await ctx.db.patch(args.scholarId, patch);
    }
  },
});

/**
 * The observer's latest read of each scholar in `scholarIds`, from the
 * analyses written in `[since, until)`. Shared by Today's "Needs a look" lane
 * and the Rounds board; the fold itself is the pure `latestObserverReads`.
 * Walks each scholar's own sessions by index, so an unrelated scholar's
 * observer write never invalidates a caller's subscription.
 */
export async function observerReadsForScholarIds(
  ctx: QueryCtx,
  scholarIds: Iterable<Id<"users">>,
  since: number,
  // Exclusive upper bound. Today wants everything since a cutoff, so it leaves
  // this open. Rounds reads a FIXED past week, where an open end would fold
  // every later analysis into the week being discussed — a week the room is
  // asked to treat as settled would keep changing, and a genuinely quiet week
  // would look busy.
  until: number = Number.POSITIVE_INFINITY,
): Promise<ObserverRead[]> {
  const rows: ObserverReadRow[] = [];
  // The window as index bounds, keeping exactly the analyses the in-memory test
  // `!(t < since) && !(t >= until)` keeps for every number: a NaN or -Infinity
  // `since`, or a NaN or +Infinity `until`, is no bound at all, and a window
  // that holds no time reads nothing.
  const lower = Number.isFinite(since) ? since : null;
  const upper = Number.isFinite(until) ? until : null;
  const emptyWindow =
    since === Number.POSITIVE_INFINITY ||
    until === Number.NEGATIVE_INFINITY ||
    (lower !== null && upper !== null && lower >= upper);
  if (emptyWindow) return [];

  for (const uid of scholarIds) {
    // Same exclusions as the Today lane's stalled-quest session lookup:
    // archived, rehearsal and offline work doesn't narrate a scholar.
    // Archived sessions are left out by the index (`isArchived` is required),
    // so their rows are never read.
    const sessions = await ctx.db
      .query("sessions")
      .withIndex("by_user_and_archived", (q) =>
        q.eq("userId", uid).eq("isArchived", false),
      )
      .collect();
    for (const session of sessions) {
      if (session.isTestDrive || session.isOffline) continue;
      // Only the analyses inside the window: the range is on the index's
      // implicit `_creationTime`, so a session's older observer runs are never
      // read. A session gains an analysis on each observer run, so reading
      // them all and filtering here grew with every school day.
      const analyses = await ctx.db
        .query("analyses")
        .withIndex("by_session", (q) => {
          const bySession = q.eq("sessionId", session._id);
          if (lower === null) {
            return upper === null
              ? bySession
              : bySession.lt("_creationTime", upper);
          }
          const fromLower = bySession.gte("_creationTime", lower);
          return upper === null ? fromLower : fromLower.lt("_creationTime", upper);
        })
        .collect();
      for (const analysis of analyses) {
        rows.push({
          scholarId: String(uid),
          sessionId: String(session._id),
          createdAt: analysis._creationTime,
          summary: analysis.summary ?? null,
        });
      }
    }
  }

  return latestObserverReads(rows);
}

/**
 * Which scholars in `scholarIds` practised TODAY — the presence signal on the
 * group page's roster (spec §3.2), adopted from the retired cohort frontier
 * table so the group page keeps a "who hasn't done their reps today" glance
 * without a per-row subscription. Returns the set of scholarIds with any
 * `practiceMastery` row updated since their INSTITUTION-LOCAL midnight (the same
 * day boundary scholar practice + dailyRecap use — not UTC midnight; see
 * FIX_WAVE_PLAN.md T5). The timezone is resolved once per institution.
 *
 * Trivially removable: one query (`practicedToday`), one dot on the row
 * (§3.2's strike option) — nothing else depends on it.
 */
export async function practicedTodayScholarIds(
  ctx: QueryCtx,
  scholarIds: Iterable<Id<"users">>,
  // The reference "now" — a client-passed minute-rounded clock so the live
  // subscription re-runs across institution-local midnight (T11 — match the
  // clock to the claim). Convex reruns a query on changed arguments or database
  // writes, never because wall-clock `Date.now()` advanced; a roster left open
  // would otherwise keep yesterday's dots until an unrelated write. Defaults to
  // `Date.now()` for a server/test caller that doesn't thread a clock.
  nowMs: number = Date.now(),
): Promise<string[]> {
  const dayStartByInstitution = new Map<string, number>();
  const practicedToday: string[] = [];
  for (const scholarId of scholarIds) {
    const scholar = await ctx.db.get(scholarId);
    if (!scholar) continue;
    const instKey = scholar.institutionId ? String(scholar.institutionId) : "";
    let dayStart = dayStartByInstitution.get(instKey);
    if (dayStart === undefined) {
      const timeZone = await timeZoneForInstitution(ctx, scholar.institutionId);
      dayStart = dayStartForTimezone(nowMs, timeZone);
      dayStartByInstitution.set(instKey, dayStart);
    }
    const rows = await ctx.db
      .query("practiceMastery")
      .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
      .collect();
    if (rows.some((r) => r.updatedAt >= dayStart)) {
      practicedToday.push(String(scholarId));
    }
  }
  return practicedToday;
}

/**
 * The practiced-today dots on the group page's roster: which in-lens scholars
 * practised since their institution-local midnight.
 *
 * Scope mirrors `users.listScholars`: the caller's institution lens
 * (`institutionScope` — a pretty slug, "all", or ""/"primary" for the home
 * school). Operations staff get nothing, because this is learning data
 * (parity with the operations-staff stripping in `users.listScholars`).
 */
export const practicedToday = scholarAdminQuery({
  args: {
    institutionScope: v.optional(v.string()),
    /** Client-passed minute-rounded clock (T11). An intentional reactive
     *  dependency so the live subscription re-runs across institution-local
     *  midnight. Defaults to `Date.now()` for a caller that omits it. */
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<string[]> => {
    const nowMs = args.now ?? Date.now();

    // Operations staff administer accounts but must never see learning data.
    if (isNonTeachingOperationsRole(ctx.user.role)) return [];

    const lens = await resolveInstitutionLens(
      ctx,
      ctx.user,
      args.institutionScope ?? "",
    );
    const scholarIds = await scholarIdsInLens(ctx, lens);
    return await practicedTodayScholarIds(ctx, scholarIds, nowMs);
  },
});
