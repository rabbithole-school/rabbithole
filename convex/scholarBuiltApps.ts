// The apps scholars built, for the teacher Apps page
// (review/teacher-apps-scholar-rows-options.html, Option 2): they sit in All
// beside catalog apps, in a By scholars tab of their own, and in Archived.
//
// An app here is the code artifact in a scholar's app session — the same thing
// sessions.archiveApp / restoreApp (PR #4258) act on, and the same rule the
// scholar Home uses (lib/homeOrigin: couldHoldBuiltApp + a code artifact).
// Archive state is the session's `teacherArchivedAt`; nothing new is stored.
//
// PAGING OVER THE TENANT. A page walks the scope's sessions newest first —
// one scholar's (`by_user`) or their schools' (`by_institution`) — never the
// whole deployment, and stops when it has `numItems` cards or has looked at
// SCAN_BUDGET sessions, returning a cursor either way. So a page never fills
// up with another school's apps, and "Show more" always moves forward. A
// free build can live in a chat-primary session that no session field marks,
// so the walk tests each session rather than reading an app-only index.
//
// A row joins the scope through its builder. A teacher can publish a row's
// app to other scholars (convex/publishedApps.ts); the row then carries the
// published copy and whether it still matches the builder's current app.

import { isTileSession } from "./lib/tileSessions";
import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { teacherQuery } from "./lib/customFunctions";
import { canUserAccessScholar, requireScholarsAccessible } from "./lib/access";
import { couldHoldBuiltApp } from "./lib/homeOrigin";
import { scholarInstitutionId } from "./lib/scholarEnrollment";
import {
  APP_PLAY_LOOKBACK_MS,
  appTimeWindowStart,
  countedPlayInterval,
  readScholarAppTime,
  readScholarAppWindow,
  scholarAppTenant,
} from "./lib/appTime";
import { mergeIntervals, totalMs, type Interval } from "../shared/screenTime";
import { freePlayLineage } from "./lib/freePlayLineage";
import {
  missionForReaders,
  resolveBuildContract,
  type BuildContract,
} from "./lib/buildContract";
import { MAX_SCOPE_SCHOLARS } from "../shared/teacherAppsScope";
import {
  isPublishedCopyCurrent,
  lineageRoot,
  livePublishedApp,
  sessionAppArtifact,
} from "./lib/publishedAppSource";

export type ScholarBuiltApp = {
  sessionId: Id<"sessions">;
  title: string;
  builder: { id: Id<"users">; name: string; image: string | null };
  /** The activity it was built in, or null for a free build. */
  activityTitle: string | null;
  /** Built in a Quest the scholar wrote themselves. */
  ownQuest: boolean;
  /** Set when the app began as a teacher's starter (and has since changed). */
  fromStarter: { teacherName: string | null; starterName: string } | null;
  lastActiveAt: number;
  /** When the app's code last changed: the App designer's revision row for the
   *  artifact's current revision (`codeArtifactRevisions`), else the session's
   *  last activity when no revision row was recorded. */
  lastEditedAt: number;
  /** The activity it was built in carries a learning contract (`buildContract`). */
  hasLearningContract: boolean;
  archivedAt: number | null;
  /** The copy a teacher published to other scholars, if any. `current` is
   *  false once the builder has changed the app since the last publish. */
  published: {
    customAppId: Id<"customApps">;
    externalAppId: Id<"externalApps">;
    name: string;
    webUrl: string;
    current: boolean;
  } | null;
};

/** Building vs playing, in ms, over one window. Building is the app on screen
 *  near the scholar's own App designer (Edit) requests; playing is the rest of
 *  its time on screen (convex/lib/appTime.ts, the same rule as School › Screen
 *  time's "App building" / "Playing own app"). */
export type AppTimeSplit = { buildingMs: number; playingMs: number };

/** One scholar-built app's detail for the teacher Apps page drawer and row:
 *  its time and its learning contract. Read per app (`appDetail`), never in
 *  the paged list, so a page of cards stays cheap. */
export type ScholarAppDetail = {
  sessionId: Id<"sessions">;
  time: {
    /** From 7 × 24 hours before the caller's `now` through the latest
     *  check-in (an interval ends at its last proof, never at a clock). */
    last7Days: AppTimeSplit;
    /** Every touch-tracked stretch still kept (rows live 180 days). */
    total: AppTimeSplit;
    /** Start of the earliest stretch counted in `total`; null when none. */
    countedSince: number | null;
    /** On-screen time from older app builds that recorded no touches. It can
     *  include hours with the folio closed, so it is never added to the
     *  totals above; the drawer names it separately when it is nonzero. */
    untrackedOnScreenMs: number;
    /** The last 14 days in the scholar's school time zone, oldest first, one
     *  entry per day (zeros included), for the drawer's day-by-day bars. */
    days: { dayKey: string; buildingMs: number; playingMs: number }[];
  };
  /** The newest picture of the app: the frame saved with the scholar's most
   *  recent turn that carried one (`messages.appSnapshotStorageId`), from the
   *  card's session, else the rest of its free-play lineage. Null when no turn
   *  ever carried one; the row then keeps its letter tile. */
  snapshotUrl: string | null;
  /** The activity's mission (`activities.buildContract`), with the editor's
   *  own labels' fields: Mission = gate, Must be true = invariants, Scholar
   *  owns = freedoms. Null when the app's activity has none (or no activity).
   *  A world-shape contract (lib/buildContract.ts resolveBuildContract) also
   *  fills `world`, `question` and `limits`; its truths are `mustBeTrue`, with
   *  no mission line and nothing scholar-owned. */
  learningContract: {
    activityId: Id<"activities">;
    activityTitle: string;
    unitId: Id<"units"> | null;
    lessonId: Id<"lessons"> | null;
    shape: "world" | "mission";
    mission: string | null;
    mustBeTrue: string[];
    scholarOwns: string[];
    world: string | null;
    question: string | null;
    limits: string[];
  } | null;
};

/** Narrow the walk to apps whose activity has (or lacks) a learning contract.
 *  Applied while paging, so a page still fills with matching apps. */
export type LearningContractFilter = "with" | "without";

/** Sessions one page may look at before handing back a cursor. */
export const SCAN_BUDGET = 300;
/** Sessions read per source per step of the walk. */
const CHUNK = 60;
const MAX_PAGE = 50;

/**
 * A starter copy the scholar has not touched is the teacher's app, not theirs:
 * the setup seeds it at revision 0 (lib/sessionActivitySetup.ts), and every
 * write bumps the revision. A copy with no revision at all predates that
 * stamping and is shown, so a legacy copy is never hidden for good.
 */
export function isUnchangedStarterCopy(
  session: Pick<Doc<"sessions">, "vibecodeStarterUsedAt">,
  artifact: Pick<Doc<"artifacts">, "revision">,
): boolean {
  return session.vibecodeStarterUsedAt != null && artifact.revision === 0;
}

/** Rehearsals, offline stubs and exemplars are not a scholar's build, and
 *  neither is a tile session: the scholar opened a first-party app from their
 *  launcher, they did not build it (lib/tileSessions.ts). */
function mayBeScholarBuild(session: Doc<"sessions">): boolean {
  return !(
    session.isTestDrive ||
    session.isOffline ||
    session.seedExemplar ||
    isTileSession(session)
  );
}

/**
 * The app a session holds as a scholar's build, or null when the session is
 * not one: the rule a card on the Apps page is made by (`cardFor`), read also
 * by `appDetail` and the staff aide's transcript (lib/scholarReads.ts). It
 * says nothing about archive state or which session of a lineage is shown.
 * `activity` is the session's own activity (null when it has none).
 */
export async function scholarBuiltAppArtifact(
  ctx: Pick<QueryCtx, "db">,
  session: Doc<"sessions">,
  activity: Doc<"activities"> | null,
): Promise<Doc<"artifacts"> | null> {
  if (!mayBeScholarBuild(session)) return null;
  // An ordinary activity's chat is never read for an artifact.
  if (!couldHoldBuiltApp(session, activity)) return null;
  // The app: the session's newest code artifact that has any code in it.
  const artifact = await sessionAppArtifact(ctx, session._id);
  if (!artifact || isUnchangedStarterCopy(session, artifact)) return null;
  return artifact;
}

type Source = (cursor: number | null) => Promise<Doc<"sessions">[]>;

export const listForScholars = teacherQuery({
  args: {
    scholarIds: v.array(v.id("users")),
    archived: v.boolean(),
    paginationOpts: paginationOptsValidator,
    // Walk direction over session start time. "desc" (the default) is newest
    // first; "asc" walks the same indexes the other way, so Oldest first costs
    // nothing extra. There is no index on edit time, so no edit-order walk.
    order: v.optional(v.union(v.literal("desc"), v.literal("asc"))),
    learningContract: v.optional(
      v.union(v.literal("with"), v.literal("without")),
    ),
  },
  handler: async (
    ctx,
    { scholarIds, archived, paginationOpts, order, learningContract },
  ) => {
    const asc = order === "asc";
    const ids = [...new Set(scholarIds)].slice(0, MAX_SCOPE_SCHOLARS);
    const done = (page: ScholarBuiltApp[]) => ({
      page,
      isDone: true,
      continueCursor: "",
    });
    if (ids.length === 0) return done([]);
    // Every id must be a scholar this teacher can reach in their current
    // institution context; the role wrapper alone would cross tenants.
    await requireScholarsAccessible(ctx, ctx.user, ids);
    const inScopeIds = new Set(ids.map(String));
    const inScope = (session: Doc<"sessions">) =>
      inScopeIds.has(String(session.userId));

    const sources = await sourcesFor(ctx, ids, asc);
    if (sources.length === 0) return done([]);

    const cached = newCache();

    const want = Math.min(Math.max(paginationOpts.numItems, 1), MAX_PAGE);
    let before =
      paginationOpts.cursor && paginationOpts.cursor !== ""
        ? Number(paginationOpts.cursor)
        : null;
    let scanned = 0;
    const page: ScholarBuiltApp[] = [];

    // Merge the sources in walk order (newest first by default). A source that
    // returned a full chunk may hold more past its last row, so only rows up
    // to the nearest such tail are safe to take this step; the walk resumes
    // past it. ("before" is the cursor in either direction.)
    while (page.length < want && scanned < SCAN_BUDGET) {
      const chunks = await Promise.all(sources.map((source) => source(before)));
      const fullTails = chunks
        .filter((chunk) => chunk.length === CHUNK)
        .map((chunk) => chunk[chunk.length - 1]._creationTime);
      const bound =
        fullTails.length === 0
          ? null
          : asc
            ? Math.min(...fullTails)
            : Math.max(...fullTails);
      const merged = chunks
        .flat()
        .filter(
          (s) =>
            bound === null ||
            (asc ? s._creationTime <= bound : s._creationTime >= bound),
        )
        .sort((a, b) =>
          asc
            ? a._creationTime - b._creationTime
            : b._creationTime - a._creationTime,
        );
      if (merged.length === 0) return done(page);
      for (const session of merged) {
        scanned += 1;
        before = session._creationTime;
        const row = await cardFor(ctx, session, archived, inScope, cached);
        if (
          row &&
          (learningContract === undefined ||
            row.hasLearningContract === (learningContract === "with"))
        ) {
          page.push(row);
        }
        if (page.length >= want || scanned >= SCAN_BUDGET) break;
      }
      const consumedAll = before === merged[merged.length - 1]._creationTime;
      if (consumedAll && bound === null) return done(page);
    }
    return { page, isDone: false, continueCursor: String(before) };
  },
});

/**
 * The session as a scholar-built app this caller may read, with its activity
 * and lineage; null otherwise. Null (never a throw) because every row on the
 * Apps page subscribes: one out-of-reach app must not take the page down.
 *   • a rehearsal belongs to a teacher, not a scholar;
 *   • the builder must be a scholar this caller can reach — the role wrapper
 *     alone would cross tenants;
 *   • the session must be from the scholar's CURRENT school (unstamped = the
 *     primary school's): an app from a school they left is that school's
 *     record (TRA-637), as on School › Screen time;
 *   • it must hold an app by the Apps list's own rule.
 */
async function readableScholarApp(
  ctx: QueryCtx & { user: Doc<"users"> },
  sessionId: Id<"sessions">,
): Promise<{
  session: Doc<"sessions">;
  activity: Doc<"activities"> | null;
  lineage: Doc<"sessions">[];
} | null> {
  const session = await readableScholarSession(ctx, sessionId);
  if (!session) return null;
  const activity = session.activityId
    ? await ctx.db.get(session.activityId)
    : null;
  if (!(await scholarBuiltAppArtifact(ctx, session, activity))) return null;
  return { session, activity, lineage: await freePlayLineage(ctx, session) };
}

/** The first three checks of `readableScholarApp`, which say nothing yet
 *  about whether the session holds an app. */
async function readableScholarSession(
  ctx: QueryCtx & { user: Doc<"users"> },
  sessionId: Id<"sessions">,
): Promise<Doc<"sessions"> | null> {
  const session = await ctx.db.get(sessionId);
  if (!session || session.isTestDrive) return null;
  if (!(await canUserAccessScholar(ctx, ctx.user, session.userId))) return null;
  const tenant = await scholarAppTenant(ctx, session.userId);
  if (!tenant.owns(session.institutionId)) return null;
  return session;
}

/** A contract's lines for the Apps page drawer, read through the resolver.
 *  Exported for its test. */
export function learningContractLines(
  contract: BuildContract,
): Omit<
  NonNullable<ScholarAppDetail["learningContract"]>,
  "activityId" | "activityTitle" | "unitId" | "lessonId"
> {
  const resolved = resolveBuildContract(contract);
  return {
    shape: resolved.shape,
    ...missionForReaders(contract),
    ...(resolved.shape === "world"
      ? {
          world: resolved.world,
          question: resolved.question || null,
          limits: resolved.limits,
        }
      : { world: null, question: null, limits: [] }),
  };
}

/**
 * One scholar-built app's time and learning contract, for the Apps page
 * drawer (one app at a time). `sessionId` is the card's session; time sums
 * its free-play lineage (lib/appTime.ts → readScholarAppTime). `now` is the
 * caller's clock, so the query never reads one; it only places where the
 * windows start, so the Apps page floors it to the hour and the numbers still
 * move with every check-in. Null for a session that is not a scholar-built
 * app this caller may read.
 */
export const appDetail = teacherQuery({
  args: { sessionId: v.id("sessions"), now: v.number() },
  handler: async (
    ctx,
    { sessionId, now },
  ): Promise<ScholarAppDetail | null> => {
    const app = await readableScholarApp(ctx, sessionId);
    if (!app) return null;
    const { session, activity, lineage } = app;
    const contract = activity?.buildContract;
    const lesson =
      contract && activity?.lessonId ? await ctx.db.get(activity.lessonId) : null;
    return {
      sessionId: session._id,
      time: await readScholarAppTime(ctx, session, now, lineage),
      snapshotUrl: await newestAppSnapshotUrl(ctx, session, lineage),
      learningContract:
        activity && contract
          ? {
              activityId: activity._id,
              activityTitle: activity.title,
              unitId: lesson?.unitId ?? null,
              lessonId: activity.lessonId ?? null,
              ...learningContractLines(contract),
            }
          : null,
    };
  },
});

/** What one Apps list row draws: its thumbnail and one window's bar. */
export type ScholarAppRowTime = {
  snapshotUrl: string | null;
  time: AppTimeSplit;
};

/**
 * The Apps list row's read: the newest frame and ONE window's building vs
 * playing. Every visible row subscribes, so it stays light: "week" reads only
 * the last 7 days of play rows and the transcript around them, and the frame
 * comes from the scholar's own turns, which a streaming reply never touches.
 * The drawer's full read is `appDetail`. Null when the caller may not read
 * the app (readableScholarApp).
 */
export const appRowTime = teacherQuery({
  args: {
    sessionId: v.id("sessions"),
    now: v.number(),
    window: v.union(v.literal("week"), v.literal("all")),
  },
  handler: async (
    ctx,
    { sessionId, now, window },
  ): Promise<ScholarAppRowTime | null> => {
    const app = await readableScholarApp(ctx, sessionId);
    if (!app) return null;
    return {
      snapshotUrl: await newestAppSnapshotUrl(ctx, app.session, app.lineage),
      time: await readScholarAppWindow(ctx, app.session, now, window, app.lineage),
    };
  },
});

/** A scholar-built app that was on screen in a window, for the Apps page's
 *  "Most played" order: its card's session, and its on-screen time there
 *  (building plus playing, so never less than its playing time). No card:
 *  the page asks `appCard` for the ones it shows. */
export type PlayedScholarApp = { sessionId: Id<"sessions">; onScreenMs: number };

/** Play rows one `playedForScholars` read may look at across the whole
 *  scope. Rows are small; this keeps a big school's All time read well
 *  inside the per-query limits. */
export const PLAYED_ROW_BUDGET = 8_000;

/** Apps one `playedForScholars` read ranks at most. Each costs a handful of
 *  index reads (its session, its lineage, the card gate) against the
 *  per-query limit on them, beside the scope's own access and play-row
 *  reads, so a 300-scholar All time read stays inside it. Past the cap, the
 *  apps with the least on-screen time are left to the walk; the page sorts
 *  them by their time once loaded. */
export const MAX_PLAYED_APPS = 150;

/** Rounds of handing leftover play-row budget to scholars whose share ran
 *  out. Each round is one more read per such scholar. */
const BUDGET_ROUNDS = 3;

/**
 * Every unarchived app in the scope that was on screen in the window, most
 * on-screen time first: what the Apps page's By scholars tab ranks under
 * "Most played". The paged walk (`listForScholars`) goes by session start, so
 * an older app played this week could sit pages down; this read finds every
 * app with play time instead, from the scholars' play rows (`by_user_startedAt`).
 * The page orders them by each row's exact playing time (`appRowTime`, the
 * read the row's bar makes) and fetches cards (`appCard`) only for the rows
 * it shows, so this read never touches an app's code: it stops at the card
 * rule's cheap half (`cardGate`). A session that passes it but holds no app
 * gets a null card and is dropped there.
 *
 * Rows are read scholar by scholar, newest first: an even share of
 * PLAYED_ROW_BUDGET each, then, for up to BUDGET_ROUNDS rounds, what is left
 * goes evenly to the scholars whose reads ran out, from where they stopped.
 * Past the budget,
 * or past MAX_PLAYED_APPS, an app is left to the walk; the page still sorts
 * every loaded row by its time, so it lands in place once loaded.
 */
export const playedForScholars = teacherQuery({
  args: {
    scholarIds: v.array(v.id("users")),
    now: v.number(),
    window: v.union(v.literal("week"), v.literal("all")),
    learningContract: v.optional(
      v.union(v.literal("with"), v.literal("without")),
    ),
  },
  handler: async (
    ctx,
    { scholarIds, now, window, learningContract },
  ): Promise<PlayedScholarApp[]> => {
    const ids = [...new Set(scholarIds)].slice(0, MAX_SCOPE_SCHOLARS);
    if (ids.length === 0) return [];
    // Every id must be a scholar this teacher can reach in their current
    // institution context; the role wrapper alone would cross tenants.
    await requireScholarsAccessible(ctx, ctx.user, ids);
    const inScopeIds = new Set(ids.map(String));
    const inScope = (session: Doc<"sessions">) =>
      inScopeIds.has(String(session.userId));

    const since = appTimeWindowStart(window, now);
    const bounds: Interval = { start: since, end: Number.POSITIVE_INFINITY };
    // Each played session's touch-tracked intervals in the window, by the
    // rule the row's own bar uses (lib/appTime.ts → countedPlayInterval).
    const played = new Map<Id<"sessions">, Interval[]>();
    const collect = (
      rows: Doc<"appPlaySessions">[],
      tenant: Awaited<ReturnType<typeof scholarAppTenant>>,
    ) => {
      for (const row of rows) {
        if (row.interactionTracked !== true) continue;
        const interval = countedPlayInterval(row, tenant, bounds, now);
        if (!interval) continue;
        const list = played.get(row.sessionId);
        if (list) list.push(interval);
        else played.set(row.sessionId, [interval]);
      }
    };
    const rowsOf = (scholarId: Id<"users">, before: number | null, take: number) =>
      ctx.db
        .query("appPlaySessions")
        .withIndex("by_user_startedAt", (q) => {
          const from = q
            .eq("userId", scholarId)
            .gte("startedAt", since - APP_PLAY_LOOKBACK_MS);
          return before === null ? from : from.lt("startedAt", before);
        })
        .order("desc")
        .take(take);

    type Reader = {
      scholarId: Id<"users">;
      tenant: Awaited<ReturnType<typeof scholarAppTenant>>;
      /** Where the last read stopped; null before the first. */
      oldest: number | null;
    };
    let left = PLAYED_ROW_BUDGET;
    // A reader whose read came back full may hold more. (A row starting in
    // the very millisecond a read stopped at is skipped; the walk still has
    // it.)
    const readFor = async (reader: Reader, take: number) => {
      const rows = await rowsOf(reader.scholarId, reader.oldest, take);
      left -= rows.length;
      collect(rows, reader.tenant);
      if (rows.length < take) return false;
      reader.oldest = rows[rows.length - 1].startedAt;
      return true;
    };
    let ranOut: Reader[] = [];
    const share = Math.max(1, Math.floor(PLAYED_ROW_BUDGET / ids.length));
    for (const scholarId of ids) {
      const reader: Reader = {
        scholarId,
        tenant: await scholarAppTenant(ctx, scholarId),
        oldest: null,
      };
      if (await readFor(reader, share)) ranOut.push(reader);
    }
    for (let round = 0; round < BUDGET_ROUNDS && ranOut.length > 0; round++) {
      const still: Reader[] = [];
      for (const [index, reader] of ranOut.entries()) {
        const extra = Math.floor(left / (ranOut.length - index));
        if (extra <= 0) continue;
        if (await readFor(reader, extra)) still.push(reader);
      }
      ranOut = still;
    }

    // A lineage's time is one app's time, shown on its card (the newest
    // copy): group played sessions by lineage, then find its card by the
    // list's own rule. Only unarchived cards: "Most played" lives on By
    // scholars, which lists none.
    const cached = newCache();
    const seen = new Set<Id<"sessions">>();
    const result: (PlayedScholarApp & { lastActiveAt: number })[] = [];
    // Most on-screen time first, so the cap leaves out the least played.
    const byTime = [...played.entries()]
      .map(([sessionId, intervals]) => ({
        sessionId,
        ms: totalMs(mergeIntervals(intervals)),
      }))
      .sort((a, b) => b.ms - a.ms);
    let lineages = 0;
    for (const { sessionId } of byTime) {
      if (lineages >= MAX_PLAYED_APPS) break;
      if (seen.has(sessionId)) continue;
      lineages += 1;
      const session = await ctx.db.get(sessionId);
      if (!session || !inScope(session)) continue;
      const lineage = await freePlayLineage(ctx, session);
      const intervals: Interval[] = [];
      for (const member of lineage) {
        seen.add(member._id);
        intervals.push(...(played.get(member._id) ?? []));
      }
      const onScreenMs = totalMs(mergeIntervals(intervals));
      if (onScreenMs <= 0) continue;
      for (const member of lineage) {
        const gate = await cardGate(ctx, member, false, inScope, cached);
        if (
          gate &&
          (learningContract === undefined ||
            (gate.activity?.buildContract != null) ===
              (learningContract === "with"))
        ) {
          result.push({
            sessionId: member._id,
            onScreenMs,
            lastActiveAt: member.lastMessageAt ?? member._creationTime,
          });
        }
      }
    }
    return result
      .sort(
        (a, b) => b.onScreenMs - a.onScreenMs || b.lastActiveAt - a.lastActiveAt,
      )
      .map(({ sessionId, onScreenMs }) => ({ sessionId, onScreenMs }));
  },
});

/**
 * One scholar-built app's card, by the list's own rule (`cardFor`), in
 * whatever archive state it is in: for a "Most played" row the paged walk
 * has not loaded. One app per read, so a page of them never reads more than
 * one app's code at a time. Null when the caller may not read the session or
 * it is not a card (no app, an untouched starter copy, or not the newest
 * session of its lineage).
 */
export const appCard = teacherQuery({
  args: { sessionId: v.id("sessions") },
  handler: async (ctx, { sessionId }): Promise<ScholarBuiltApp | null> => {
    const session = await readableScholarSession(ctx, sessionId);
    if (!session) return null;
    return await cardFor(
      ctx,
      session,
      session.teacherArchivedAt != null,
      () => true,
      newCache(),
    );
  },
});

/** How many of a session's newest scholar turns the snapshot lookup looks
 *  through before moving on: a builder uploads a frame only when the app
 *  changed, so the newest one is rarely far back, and this keeps the read
 *  bounded. */
const SNAPSHOT_SCAN = 200;

/**
 * The newest picture of a scholar's app: the frame saved with the most recent
 * turn that carried one (`messages.appSnapshotStorageId`, the same frame the
 * transcript view shows and a starter promotion reuses). Frames ride on the
 * scholar's own turns, so only `role: "user"` rows are read: a streaming
 * reply patches its own row many times a second and must not re-run this.
 * The card's own session first, then the rest of its lineage, newest first.
 */
async function newestAppSnapshotUrl(
  ctx: QueryCtx,
  session: Doc<"sessions">,
  lineage: readonly Doc<"sessions">[],
): Promise<string | null> {
  const others = lineage
    .filter((member) => member._id !== session._id)
    .sort((a, b) => b._creationTime - a._creationTime);
  for (const member of [session, ...others]) {
    let scanned = 0;
    for await (const message of ctx.db
      .query("messages")
      .withIndex("by_session_role", (q) =>
        q.eq("sessionId", member._id).eq("role", "user"),
      )
      .order("desc")) {
      if (message.appSnapshotStorageId) {
        return await ctx.storage.getUrl(message.appSnapshotStorageId);
      }
      if (++scanned >= SNAPSHOT_SCAN) break;
    }
  }
  return null;
}

/** Where the scope's sessions live: one scholar's own, or their schools'. */
async function sourcesFor(
  ctx: QueryCtx,
  ids: Id<"users">[],
  asc: boolean,
): Promise<Source[]> {
  const direction = asc ? "asc" : "desc";
  if (ids.length === 1) {
    const userId = ids[0];
    return [
      (cursor) =>
        ctx.db
          .query("sessions")
          .withIndex("by_user", (q) =>
            cursor === null
              ? q.eq("userId", userId)
              : asc
                ? q.eq("userId", userId).gt("_creationTime", cursor)
                : q.eq("userId", userId).lt("_creationTime", cursor),
          )
          .order(direction)
          .take(CHUNK),
    ];
  }
  const institutions = new Set<Id<"institutions">>();
  for (const id of ids) {
    const iid = await scholarInstitutionId(ctx, id);
    if (iid) institutions.add(iid);
  }
  return [...institutions].map(
    (institutionId): Source =>
      (cursor) =>
        ctx.db
          .query("sessions")
          .withIndex("by_institution", (q) =>
            cursor === null
              ? q.eq("institutionId", institutionId)
              : asc
                ? q.eq("institutionId", institutionId).gt("_creationTime", cursor)
                : q.eq("institutionId", institutionId).lt("_creationTime", cursor),
          )
          .order(direction)
          .take(CHUNK),
  );
}

type Cached = <T>(key: string, load: () => Promise<T>) => Promise<T>;

function newCache(): Cached {
  const cache = new Map<string, unknown>();
  return async <T,>(key: string, load: () => Promise<T>) => {
    if (!cache.has(key)) cache.set(key, await load());
    return cache.get(key) as T;
  };
}

/**
 * The card rule without its one heavy read, the app's code: in scope, a
 * scholar's build, in the asked archive state, a session that can hold a
 * built app, and the newest session of its free-play lineage. Returns the
 * session's activity when it passes. A session that passes may still hold no
 * app (no code yet, or a starter copy nobody touched); `cardFor` finishes
 * the rule. `playedForScholars` stops here, so ranking every played app
 * never reads every app's code.
 */
async function cardGate(
  ctx: QueryCtx,
  session: Doc<"sessions">,
  archived: boolean,
  inScope: (session: Doc<"sessions">) => boolean,
  cached: Cached,
): Promise<{ activity: Doc<"activities"> | null } | null> {
  if (!inScope(session)) return null;
  if (!mayBeScholarBuild(session)) return null;
  if ((session.teacherArchivedAt != null) !== archived) return null;
  const activity = session.activityId
    ? await cached(`activity:${session.activityId}`, () =>
        ctx.db.get(session.activityId!),
      )
    : null;
  if (!couldHoldBuiltApp(session, activity)) return null;
  // One card per free-play lineage: its newest session. A copy is always
  // newer than what it copies, so a session that has a copy steps aside
  // (archive and restore already act on the whole lineage).
  const copy = await ctx.db
    .query("sessions")
    .withIndex("by_free_play_of", (q) => q.eq("freePlayOf", session._id))
    .first();
  if (copy && copy.userId === session.userId) return null;
  return { activity };
}

async function cardFor(
  ctx: QueryCtx,
  session: Doc<"sessions">,
  archived: boolean,
  inScope: (session: Doc<"sessions">) => boolean,
  cached: Cached,
): Promise<ScholarBuiltApp | null> {
  const gate = await cardGate(ctx, session, archived, inScope, cached);
  if (!gate) return null;
  const { activity } = gate;
  const artifact = await scholarBuiltAppArtifact(ctx, session, activity);
  if (!artifact) return null;

  const builder = await cached(`user:${session.userId}`, () =>
    ctx.db.get(session.userId),
  );
  const unit = session.unitId
    ? await cached(`unit:${session.unitId}`, () => ctx.db.get(session.unitId!))
    : null;
  const starter =
    session.vibecodeStarterUsedAt != null && activity?.starterAppId
      ? await cached(`starter:${activity.starterAppId}`, async () => {
          const app = await ctx.db.get(activity.starterAppId!);
          if (!app) return null;
          const teacher = app.createdBy ? await ctx.db.get(app.createdBy) : null;
          return {
            starterName: app.name,
            teacherName: teacher?.name ?? teacher?.username ?? null,
          };
        })
      : null;
  // The code's last change: the revision row stamped for the artifact's
  // current revision, read by its index. The live artifact row carries no edit
  // time of its own, so a session with no recorded revision falls back to its
  // last activity.
  const revisionRow =
    artifact.revision != null
      ? await ctx.db
          .query("codeArtifactRevisions")
          .withIndex("by_artifact_revision", (q) =>
            q.eq("artifactId", artifact._id).eq("revision", artifact.revision!),
          )
          .first()
      : null;
  const lastActiveAt = session.lastMessageAt ?? session._creationTime;
  const publishedCopy = await livePublishedApp(
    ctx,
    (await lineageRoot(ctx, session))._id,
  );
  return {
    sessionId: session._id,
    title: artifact.title || session.title,
    builder: {
      id: session.userId,
      name: builder?.name ?? builder?.username ?? "Scholar",
      image: builder?.image ?? null,
    },
    activityTitle: activity?.title ?? null,
    ownQuest: unit?.authorScholarId === session.userId,
    fromStarter: starter,
    lastActiveAt,
    lastEditedAt: revisionRow?.createdAt ?? lastActiveAt,
    hasLearningContract: activity?.buildContract != null,
    archivedAt: session.teacherArchivedAt ?? null,
    published: publishedCopy
      ? {
          customAppId: publishedCopy.app._id,
          externalAppId: publishedCopy.catalog._id,
          name: publishedCopy.catalog.name,
          webUrl: publishedCopy.catalog.webUrl,
          current: isPublishedCopyCurrent(publishedCopy.app, artifact),
        }
      : null,
  };
}
