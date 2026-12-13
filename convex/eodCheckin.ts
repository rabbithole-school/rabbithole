/**
 * End-of-day Slack posts for each group-linked channel (cron 2:05 pm HST on
 * weekdays). Each post goes out only when it has something to show:
 *
 *   - "Today's builds": each scholar's newest build screenshot of the day, on
 *     a day at least one scholar in the channel's groups built something.
 *   - "Screen time this week", on Fridays: the class's BunnyPad week, with
 *     charts in its thread (eodScreenTimeCharts.ts).
 *
 * A day with neither posts nothing and leaves no `eodCheckins` row (a day
 * whose builds could not be read keeps a row, so it can try again). The two
 * posts go out independently: one failing never holds back the other, and a
 * retry sends only the part still missing. The generated summary and its
 * questions were retired on 2026-12-03 (Andy's decision board, card
 * "reader-1").
 *
 * The builds post, or on a Friday without one the roundup, is the thread the
 * hourly activity updates reply in (slackNotifications.flushActivityUpdates);
 * a day without one drops them.
 */
import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  deliveryId,
  deliveryMetadata,
  EOD_MESSAGE_EVENT_TYPE,
  checkinDateLabel,
  checkinDayKey,
  checkinDayStartMs,
  isCheckinWeekend,
  renderWeekScreenTime,
  schoolSplitMinutes,
  withLastWeek,
  sanitizeEodSlackText,
  buildsPostBlocks,
  buildsPostText,
  renderBuildSnapshotPost,
  type EodBuildSnapshot,
  type EodBuildSnapshotPost,
  type EodWeekScreenTime,
} from "./lib/eodCheckin";
import { sessionPath, siteUrl, withBase } from "./lib/channels";
import { effectiveInstitutionTimeZone } from "./lib/institutionTime";
import {
  fetchConversationHistory,
  messageWithDeliveryMetadata,
  postMessage,
  uploadFileToSlack,
  type SlackMessage,
} from "./lib/slackApi";
import { suspendedInstitutionIds } from "./lib/access";
import { scholarInstitutionId as resolveScholarInstitutionId } from "./lib/scholarEnrollment";
import {
  dayKeyForTimezone,
  dayStartForDayKey,
  shiftDayKey,
  weekdayForDayKey,
} from "../shared/institutionDay";
import { readScholarDayUsage, type ScholarUsageScope } from "./deviceActivity";
import { primaryInstitutionId } from "./lib/primaryInstitution";
import { countsInStaffRoundup } from "./lib/enrollmentStanding";
import { sniffImageMime } from "./lib/imageBytes";
import { sumScholarWeeks } from "../shared/screenTimeWeek";
import { nextOpenSchoolDayKeys } from "./lib/schoolDays";

const LIST_LIMIT = 20;
// Andy's 2026-08-03 ruling: an unfinalized claim is reclaimable after 2 hours.
const CHECKIN_CLAIM_STALE_MS = 2 * 60 * 60 * 1000;
const RETRY_SWEEP_LIMIT = 20;
const MAX_RETRY_ATTEMPTS = 5;
const RETRY_BASE_MS = 5 * 60 * 1000;
// Slack processes an upload for about two seconds before an image block may
// name it; a post sooner fails `invalid_blocks` (live probe, 2026-11-09). Each
// try waits that long first, and five tries cover ten seconds.
const BUILD_POST_ATTEMPTS = 5;
const BUILD_POST_WAIT_MS = 2_000;
// The whole builds step gets this long. Past it the post is retried on a
// later sweep, so one stalled upload can't hold up the other channels.
const BUILD_DELIVERY_BUDGET_MS = 45_000;

function retryDelayMs(attempt: number, retryAfterMs?: number): number {
  const backoff = Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1), 60 * 60 * 1000);
  return Math.max(backoff, retryAfterMs ?? 0);
}

// The Workshop screenshots an app after every build change, for the builder
// model's own render check (`messages.renderCheck`). The newest of those taken
// today is what a scholar's app looked like when they last changed it, so the
// builds post shows it. A builder turn spans several assistant rows and play
// replies add more, so each session is read back a long way, under one budget
// for the channel. A build followed by more than 80 assistant rows in the
// same session goes unpictured. A turn that began just before midnight still
// counts when its screenshot was taken after.
const BUILD_SNAPSHOT_SESSION_SCAN_LIMIT = 80;
const BUILD_SNAPSHOT_CHANNEL_SCAN_BUDGET = 2_000;
const BUILD_TURN_LEAD_MS = 15 * 60 * 1000;
// One image per scholar, and a hard cap for a channel shared by several groups.
const MAX_BUILD_SNAPSHOTS = 10;

async function latestBuildSnapshot(
  ctx: QueryCtx,
  sessionId: Id<"sessions">,
  dayStartMs: number,
  nowMs: number,
  budget: { rows: number },
): Promise<{ storageId: Id<"_storage">; answeredAt: number } | null> {
  let scanned = 0;
  for await (const message of ctx.db
    .query("messages")
    .withIndex("by_session_role", (q) =>
      q
        .eq("sessionId", sessionId)
        .eq("role", "assistant")
        .gte("_creationTime", dayStartMs - BUILD_TURN_LEAD_MS),
    )
    .order("desc")) {
    if (scanned >= BUILD_SNAPSHOT_SESSION_SCAN_LIMIT || budget.rows <= 0) {
      return null;
    }
    scanned += 1;
    budget.rows -= 1;
    const check = message.renderCheck;
    if (
      check?.snapshotStorageId &&
      check.answeredAt !== undefined &&
      check.answeredAt >= dayStartMs &&
      check.answeredAt <= nowMs
    ) {
      return { storageId: check.snapshotStorageId, answeredAt: check.answeredAt };
    }
  }
  return null;
}

/**
 * Whether a session's picture may go to this school's channel. A teacher
 * archived it for a reason; a rehearsal is a teacher's, never a scholar's
 * build; and a session stamped to another school stays there. The day's
 * wonders note applies the same rule to a wonder's chat (dayWonders.ts).
 */
export function buildSessionPostable(
  session: Doc<"sessions">,
  institutionId: Id<"institutions">,
): boolean {
  return (
    session.teacherArchivedAt === undefined &&
    session.isTestDrive !== true &&
    (session.institutionId === undefined ||
      session.institutionId === institutionId)
  );
}

/**
 * Each scholar's newest build screenshot of the day. An empty list means
 * nobody in the channel's groups built anything, and the day gets no builds
 * post.
 */
export const collectBuildSnapshots = internalQuery({
  args: {
    groupIds: v.array(v.id("scholarGroups")),
    dayStartMs: v.number(),
    nowMs: v.number(),
  },
  handler: async (ctx, args): Promise<EodBuildSnapshot[]> => {
    const { institutionId, scholarIds } = await channelRoster(
      ctx,
      args.groupIds,
    );
    if (!institutionId) return [];
    const budget = { rows: BUILD_SNAPSHOT_CHANNEL_SCAN_BUDGET };
    const snapshots: EodBuildSnapshot[] = [];
    for (const scholarId of scholarIds) {
      if (snapshots.length >= MAX_BUILD_SNAPSHOTS || budget.rows <= 0) break;
      const scholar = await ctx.db.get(scholarId);
      if (!scholar) continue;
      const sessions = await ctx.db
        .query("sessions")
        .withIndex("by_user_last_message", (q) =>
          q.eq("userId", scholarId).gte("lastMessageAt", args.dayStartMs),
        )
        .order("desc")
        .take(LIST_LIMIT);
      let newest: {
        session: Doc<"sessions">;
        storageId: Id<"_storage">;
        answeredAt: number;
      } | null = null;
      for (const session of sessions) {
        if (!buildSessionPostable(session, institutionId)) continue;
        const snapshot = await latestBuildSnapshot(
          ctx,
          session._id,
          args.dayStartMs,
          args.nowMs,
          budget,
        );
        if (snapshot && (!newest || snapshot.answeredAt > newest.answeredAt)) {
          newest = { session, ...snapshot };
        }
      }
      if (!newest) continue;
      snapshots.push({
        scholarId,
        sessionId: newest.session._id,
        scholarName: scholar.name?.trim() || scholar.username || "Scholar",
        sessionTitle: newest.session.title,
        sessionUrl: withBase(siteUrl(), sessionPath(newest.session._id, scholarId)),
        storageId: newest.storageId,
      });
    }
    return snapshots;
  },
});

/**
 * The saved pictures that may still go out when the thread is delivered,
 * which can be hours after they were chosen: the scholar must still be on the
 * channel's roster and the session must still be postable.
 */
export const postableBuildSnapshots = internalQuery({
  args: { checkinId: v.id("eodCheckins") },
  handler: async (ctx, args): Promise<EodBuildSnapshotPost[]> => {
    const checkin = await ctx.db.get(args.checkinId);
    if (!checkin?.buildSnapshots?.length) return [];
    const { institutionId, scholarIds } = await channelRoster(
      ctx,
      checkin.groupIds,
    );
    if (!institutionId) return [];
    const roster = new Set(scholarIds.map(String));
    const postable: EodBuildSnapshotPost[] = [];
    for (const snapshot of checkin.buildSnapshots) {
      if (!roster.has(String(snapshot.scholarId))) continue;
      const session = await ctx.db.get(snapshot.sessionId);
      if (
        !session ||
        String(session.userId) !== String(snapshot.scholarId) ||
        !buildSessionPostable(session, institutionId)
      ) {
        continue;
      }
      postable.push(snapshot);
    }
    return postable;
  },
});

export const linkedGroups = internalQuery({
  args: {},
  handler: async (ctx) => {
    // Suspended institutions get NO autonomous end-of-day post — this is the
    // one scheduled, school-facing job that enumerates a school's groups without
    // any scholar action to trigger it, so it needs an explicit skip. (Reactive
    // background work — observer runs, Slack notifications, digest generation —
    // is already suppressed because its originating user actions throw at the
    // requireUser suspension chokepoint; see convex/lib/access.ts.)
    const suspended = await suspendedInstitutionIds(ctx);
    const groups = await ctx.db.query("scholarGroups").collect();
    return groups.filter(
      (group): group is typeof group & { slackChannelId: string } =>
        Boolean(group.slackChannelId) &&
        !(group.institutionId !== undefined && suspended.has(group.institutionId)),
    );
  },
});

/**
 * The IANA timezone the end-of-day boundaries + date label should use for a
 * channel, resolved from its (single) institution. A missing/absent institution
 * → Pacific/Honolulu, so the primary channel's "today" window stays exactly
 * what the old fixed-HST math produced.
 */
export const institutionTimeZone = internalQuery({
  args: { institutionId: v.union(v.id("institutions"), v.null()) },
  handler: async (ctx, { institutionId }) => {
    const institution = institutionId ? await ctx.db.get(institutionId) : null;
    return effectiveInstitutionTimeZone(institution?.timeZone);
  },
});

/**
 * One Saturday-through-Friday week of a class's BunnyPad time (TRA-589), from
 * the same read model and the same weekly sum as School › Screen time, so the
 * post and the page agree. `weeksBack` 0 is the week ending on the check-in's
 * Friday, 1 the week before. Test accounts are left out. Null unless the
 * check-in day is a Friday.
 *
 * Its own query, apart from the builds read: a week of heartbeats is tens of
 * thousands of rows, and a failure here must cost only the screen-time post.
 */
export const collectWeekScreenTime = internalQuery({
  args: {
    groupIds: v.array(v.id("scholarGroups")),
    dayStartMs: v.number(),
    weeksBack: v.union(v.literal(0), v.literal(1)),
  },
  handler: async (
    ctx,
    { groupIds, dayStartMs, weeksBack },
  ): Promise<EodWeekScreenTime | null> => {
    const { institutionId, scholarIds } = await channelRoster(ctx, groupIds);
    if (!institutionId) return null;
    const institution = await ctx.db.get(institutionId);
    const timeZone = effectiveInstitutionTimeZone(institution?.timeZone);
    const fridayKey = dayKeyForTimezone(dayStartMs, timeZone);
    // weekdayForDayKey is 0=Sun…6=Sat.
    if (weekdayForDayKey(fridayKey) !== 5) return null;
    const endDayKey = shiftDayKey(fridayKey, -7 * weeksBack);
    const startDayKey = shiftDayKey(endDayKey, -6);
    const rows = await readScholarDayUsage(
      ctx,
      await cohortUsageScope(ctx, institutionId, scholarIds),
      startDayKey,
      endDayKey,
    );
    // Monday through Friday after Saturday, minus the school's closures.
    const schoolDays = (
      await nextOpenSchoolDayKeys(ctx, institutionId, startDayKey, timeZone, 5, {
        maxCalendarDays: 6,
      })
    ).filter((key) => key <= endDayKey).length;
    const weekById = new Map(
      sumScholarWeeks(rows).map((week) => [week.scholarId, week]),
    );
    // The bell schedule decides which minutes fall in school hours; on a day
    // the scholar was marked absent, those minutes were spent outside school.
    // An appointment or early-release day keeps the bell-schedule split: the
    // scholar may have been at school for part of it.
    const absentDayKeysById = new Map<string, Set<string>>();
    const scholars = [];
    for (const scholarId of scholarIds) {
      const scholar = await ctx.db.get(scholarId);
      if (!scholar) continue;
      const week = weekById.get(scholarId);
      const totals = week?.totals;
      const split = schoolSplitMinutes(
        week?.days ?? [],
        absentDayKeysById.get(String(scholarId)) ?? new Set(),
      );
      const builderMinutes = totals?.builder.onScreenMinutes ?? 0;
      const buildingMinutes = Math.min(
        totals?.builder.activeMinutes ?? 0,
        builderMinutes,
      );
      scholars.push({
        scholarId,
        name: scholar.name?.trim() || scholar.username || "Scholar",
        url: withBase(
          siteUrl(),
          `/school/screen-time?scholar=${scholarId}&end=${endDayKey}`,
        ),
        inSchoolMinutes: split.inSchoolMinutes,
        outsideSchoolMinutes: split.outsideSchoolMinutes,
        buildingMinutes,
        playingMinutes: builderMinutes - buildingMinutes,
      });
    }
    scholars.sort((a, b) => a.name.localeCompare(b.name));
    return { startDayKey, endDayKey, schoolDays, scholars };
  },
});

/**
 * The screen-time read scope for one class. Callers pass the roster from
 * `channelRoster`, which keeps only groups whose every scholar resolves to
 * this institution, so the roster is already in tenant.
 */
async function cohortUsageScope(
  ctx: QueryCtx,
  institutionId: Id<"institutions">,
  scholarIds: Id<"users">[],
): Promise<ScholarUsageScope> {
  return {
    institutionIds: [institutionId],
    scholarIds,
    roster: async () => scholarIds,
    scholarAllowed: () => true,
    playInstitutionAllowed: (id) => id === institutionId,
    primaryInstitutionId: (await primaryInstitutionId(ctx)) ?? undefined,
    fallbackInstitutionId: institutionId,
  };
}

/** A Friday's class, for its screen-time charts; null otherwise. */
async function chartCohort(ctx: QueryCtx, checkinId: Id<"eodCheckins">) {
  const checkin = await ctx.db.get(checkinId);
  if (!checkin || checkin.dayStartMs === undefined) return null;
  const { tenantGroups, institutionId, scholarIds } = await channelRoster(
    ctx,
    checkin.groupIds,
  );
  if (!institutionId) return null;
  const institution = await ctx.db.get(institutionId);
  const timeZone = effectiveInstitutionTimeZone(institution?.timeZone);
  const endDayKey = dayKeyForTimezone(checkin.dayStartMs, timeZone);
  if (weekdayForDayKey(endDayKey) !== 5) return null;
  return {
    institutionId,
    timeZone,
    endDayKey,
    tenantGroups,
    scholarIds,
  };
}

/**
 * The week behind a Friday roundup's charts: the seven days and each
 * scholar's class (the first of the channel's groups they are in). Test
 * accounts are left out.
 */
export const screenTimeChartWeek = internalQuery({
  args: { checkinId: v.id("eodCheckins") },
  handler: async (ctx, { checkinId }) => {
    const cohort = await chartCohort(ctx, checkinId);
    if (!cohort) return null;
    const classes: { scholarId: string; scholarName: string; className: string }[] = [];
    for (const scholarId of cohort.scholarIds) {
      const scholar = await ctx.db.get(scholarId);
      const group = cohort.tenantGroups.find((candidate) =>
        candidate.scholarIds.some((id) => id === scholarId),
      );
      if (!scholar || !group) continue;
      classes.push({
        scholarId,
        scholarName: scholar.name?.trim() || scholar.username || "Scholar",
        className: group.name,
      });
    }
    return {
      timeZone: cohort.timeZone,
      allDays: Array.from({ length: 7 }, (_, index) =>
        shiftDayKey(cohort.endDayKey, index - 6),
      ),
      classes,
    };
  },
});

/**
 * One day of the class's BunnyPad time with its minute-by-minute stretches.
 * A day per call: a timeline reads every tutor turn and practice attempt.
 */
export const screenTimeChartDay = internalQuery({
  args: { checkinId: v.id("eodCheckins"), dayKey: v.string() },
  handler: async (ctx, { checkinId, dayKey }) => {
    const cohort = await chartCohort(ctx, checkinId);
    if (!cohort) return [];
    // Only the roundup's own week.
    if (dayKey > cohort.endDayKey || dayKey < shiftDayKey(cohort.endDayKey, -6)) {
      return [];
    }
    const rows = await readScholarDayUsage(
      ctx,
      await cohortUsageScope(ctx, cohort.institutionId, cohort.scholarIds),
      dayKey,
      dayKey,
      { timeline: true },
    );
    return rows.map((row) => ({
      scholarId: String(row.scholarId),
      scholarName: row.scholarName,
      dayKey: row.dayKey,
      measuredMinutes: row.measuredMinutes,
      outsideSchool: { measuredMinutes: row.outsideSchool.measuredMinutes },
      schoolDay: row.schoolDay,
      timeline: row.timeline ?? null,
    }));
  },
});

/**
 * The scholars a channel's end-of-day posts may show: the groups whose every
 * scholar belongs to the group's school, all from one school, deduplicated,
 * keeping only the scholars a staff roundup may name (`countsInStaffRoundup`:
 * enrolled, not withdrawn, not the test account). Builds and screen time both
 * read their roster here, so the rule holds for each.
 */
async function channelRoster(
  ctx: QueryCtx,
  groupIds: Id<"scholarGroups">[],
): Promise<{
  tenantGroups: Doc<"scholarGroups">[];
  institutionId: Id<"institutions"> | undefined;
  scholarIds: Id<"users">[];
}> {
  const loadedGroups = (
    await Promise.all(groupIds.map((groupId) => ctx.db.get(groupId)))
  ).filter((group): group is Doc<"scholarGroups"> => group !== null);
  const groups = (
    await Promise.all(
      loadedGroups.map(async (group) => {
        if (!group.institutionId) return null;
        const institutions = await Promise.all(
          group.scholarIds.map((scholarId) =>
            resolveScholarInstitutionId(ctx, scholarId),
          ),
        );
        return institutions.every(
          (institutionId) => institutionId === group.institutionId,
        )
          ? group
          : null;
      }),
    )
  ).filter((group): group is Doc<"scholarGroups"> => group !== null);
  const institutionId = groups[0]?.institutionId;
  const tenantGroups = groups.filter(
    (group) => group.institutionId === institutionId,
  );
  const memberIds = Array.from(
    new Map(
      tenantGroups
        .flatMap((group) => group.scholarIds)
        .map((scholarId) => [String(scholarId), scholarId]),
    ).values(),
  );
  const members = await Promise.all(memberIds.map((id) => ctx.db.get(id)));
  const scholarIds = memberIds.filter((_, index) =>
    countsInStaffRoundup(members[index]),
  );
  return { tenantGroups, institutionId, scholarIds };
}

export const claimCheckin = internalMutation({
  args: {
    channelId: v.string(),
    dateKey: v.string(),
    groupIds: v.array(v.id("scholarGroups")),
    dayStartMs: v.optional(v.number()),
    dateLabel: v.optional(v.string()),
    institutionId: v.optional(v.id("institutions")),
    force: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{ claimed: boolean; checkinId?: Id<"eodCheckins"> }> => {
    const now = Date.now();
    if (!args.force) {
      const existingClaims = await ctx.db
        .query("eodCheckins")
        .withIndex("by_channel_date", (q) =>
          q.eq("channelId", args.channelId).eq("dateKey", args.dateKey),
        )
        .collect();
      if (
        existingClaims.some((claim) => {
          // Before `lifecycle` was introduced, threadTs was written only by
          // finalization. Keep those legacy rows permanently finalized.
          const completed =
            claim.lifecycle === "completed" ||
            (claim.threadTs !== undefined && claim.lifecycle === undefined);
          return (
            completed ||
            claim.lifecycle === "failed" ||
            claim.postedAt >= now - CHECKIN_CLAIM_STALE_MS
          );
        })
      ) {
        return { claimed: false };
      }
      const staleClaim = existingClaims[0];
      if (staleClaim) {
        await ctx.db.patch(staleClaim._id, {
          postedAt: now,
          retryAt: now + CHECKIN_CLAIM_STALE_MS,
        });
        return { claimed: true, checkinId: staleClaim._id };
      }
    }
    const checkinId = await ctx.db.insert("eodCheckins", {
      channelId: args.channelId,
      dateKey: args.dateKey,
      groupIds: args.groupIds,
      postedAt: now,
      lifecycle: "parent_pending",
      retryAt: now + CHECKIN_CLAIM_STALE_MS,
      retryAttempts: 0,
      ...(args.dayStartMs === undefined ? {} : { dayStartMs: args.dayStartMs }),
      ...(args.dateLabel === undefined ? {} : { dateLabel: args.dateLabel }),
      ...(args.institutionId === undefined
        ? {}
        : { institutionId: args.institutionId }),
    });
    return { claimed: true, checkinId };
  },
});

const buildSnapshotPostValidator = v.object({
  scholarId: v.id("users"),
  sessionId: v.id("sessions"),
  storageId: v.id("_storage"),
  title: v.string(),
  caption: v.string(),
});

/**
 * Stores what the day will post, once, so a retry posts the same builds and
 * the same screen-time text. A second call returns the stored values.
 */
export const prepareCheckin = internalMutation({
  args: {
    checkinId: v.id("eodCheckins"),
    buildSnapshots: v.array(buildSnapshotPostValidator),
    weekScreenTimeText: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const checkin = await ctx.db.get(args.checkinId);
    if (!checkin) throw new Error("End-of-day post claim not found");
    if (checkin.lifecycle === "reply_pending") {
      return {
        buildSnapshots: checkin.buildSnapshots,
        weekScreenTimeText: checkin.weekScreenTimeText,
      };
    }
    const buildSnapshots =
      args.buildSnapshots.length > 0 ? args.buildSnapshots : undefined;
    await ctx.db.patch(args.checkinId, {
      buildSnapshots,
      weekScreenTimeText: args.weekScreenTimeText,
      lifecycle: "reply_pending",
    });
    return { buildSnapshots, weekScreenTimeText: args.weekScreenTimeText };
  },
});

/** Records the builds post as soon as it lands, so a retry never posts it twice. */
export const stageBuildsPost = internalMutation({
  args: {
    checkinId: v.id("eodCheckins"),
    threadTs: v.string(),
  },
  handler: async (ctx, args) => {
    const checkin = await ctx.db.get(args.checkinId);
    if (!checkin) throw new Error("End-of-day post claim not found");
    await ctx.db.patch(args.checkinId, {
      threadTs: args.threadTs,
      retryAt: Date.now() + CHECKIN_CLAIM_STALE_MS,
    });
  },
});

export const scheduleRetry = internalMutation({
  args: {
    checkinId: v.id("eodCheckins"),
    error: v.string(),
    retryAfterMs: v.optional(v.number()),
    // A post that landed while another part still waits (Friday's roundup
    // while the builds retry). If the retries run out it stays the day's
    // thread, so the hourly activity updates still have somewhere to go.
    landedTs: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const checkin = await ctx.db.get(args.checkinId);
    if (!checkin) throw new Error("End-of-day post claim not found");
    const retryAttempts = (checkin.retryAttempts ?? 0) + 1;
    if (retryAttempts >= MAX_RETRY_ATTEMPTS) {
      await ctx.db.patch(args.checkinId, {
        lifecycle: "failed",
        retryAttempts,
        retryAt: undefined,
        lastError: args.error,
        ...(checkin.threadTs === undefined && args.landedTs !== undefined
          ? { threadTs: args.landedTs }
          : {}),
      });
      console.error(
        `[EodCheckin] ${checkin.channelId}/${checkin.dateKey} exhausted retries: ${args.error}`,
      );
      return;
    }
    await ctx.db.patch(args.checkinId, {
      retryAttempts,
      retryAt: Date.now() + retryDelayMs(retryAttempts, args.retryAfterMs),
      lastError: args.error,
    });
  },
});

export const cancelCheckin = internalMutation({
  args: { checkinId: v.id("eodCheckins"), reason: v.string() },
  handler: async (ctx, args) => {
    const checkin = await ctx.db.get(args.checkinId);
    if (!checkin) throw new Error("End-of-day post claim not found");
    await ctx.db.patch(args.checkinId, {
      lifecycle: "failed",
      retryAt: undefined,
      lastError: args.reason,
    });
  },
});

export const getCheckin = internalQuery({
  args: { checkinId: v.id("eodCheckins") },
  handler: (ctx, args) => ctx.db.get(args.checkinId),
});

export const deliveryAllowed = internalQuery({
  args: { checkinId: v.id("eodCheckins") },
  handler: async (ctx, args) => {
    const checkin = await ctx.db.get(args.checkinId);
    if (
      !checkin ||
      checkin.lifecycle === "completed" ||
      checkin.lifecycle === "failed"
    ) {
      return false;
    }
    const groups = await Promise.all(
      checkin.groupIds.map((groupId) => ctx.db.get(groupId)),
    );
    let institutionId: Id<"institutions"> | undefined;
    for (const group of groups) {
      if (
        !group?.institutionId ||
        group.slackChannelId !== checkin.channelId
      ) {
        return false;
      }
      if (institutionId === undefined) institutionId = group.institutionId;
      if (group.institutionId !== institutionId) return false;
      const institutionIds = await Promise.all(
        group.scholarIds.map((scholarId) =>
          resolveScholarInstitutionId(ctx, scholarId),
        ),
      );
      if (
        institutionIds.some(
          (institutionId) => institutionId !== group.institutionId,
        )
      ) {
        return false;
      }
    }
    return true;
  },
});

export const claimDueRetries = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const due = await ctx.db
      .query("eodCheckins")
      // Undefined index values sort before timestamps. Bound at zero so
      // completed/failed rows cannot crowd due work out of the limited sweep.
      .withIndex("by_retryAt", (q) => q.gte("retryAt", 0).lte("retryAt", now))
      .take(RETRY_SWEEP_LIMIT);
    const retryable = due.filter(
      (checkin) =>
        checkin.lifecycle !== "completed" &&
        checkin.lifecycle !== "failed" &&
        checkin.retryAt !== undefined,
    );
    await Promise.all(
      retryable.map((checkin) =>
        ctx.db.patch(checkin._id, {
          // Lease this retry while the action does its Slack reconciliation.
          retryAt: now + CHECKIN_CLAIM_STALE_MS,
        }),
      ),
    );
    return retryable;
  },
});

/**
 * Marks the day delivered. `threadTs` is the day's first post (the builds, or
 * on a Friday without builds the screen-time roundup): the thread the hourly
 * activity updates reply in.
 */
export const finalizeCheckin = internalMutation({
  args: {
    checkinId: v.id("eodCheckins"),
    threadTs: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const checkin = await ctx.db.get(args.checkinId);
    if (!checkin) throw new Error("End-of-day post claim not found");
    await ctx.db.patch(args.checkinId, {
      ...(args.threadTs === undefined ? {} : { threadTs: args.threadTs }),
      lifecycle: "completed",
      retryAt: undefined,
      lastError: undefined,
    });
  },
});

/**
 * What a day posts: its builds, and on a Friday the screen-time roundup.
 * `buildsReadError` is set when the builds could not be read at all, which is
 * not the same as nobody building anything.
 */
type DayContent = {
  buildSnapshots: EodBuildSnapshotPost[];
  weekScreenTimeText?: string;
  buildsReadError?: string;
};

function hasContent(content: DayContent): boolean {
  return content.buildSnapshots.length > 0 || content.weekScreenTimeText !== undefined;
}

/**
 * The builds could not be read and there is nothing else to post: the day
 * tries again later instead of passing for a day without builds. A Friday
 * roundup is not held for it; it posts, and that day's builds are lost.
 */
function buildsNeedReread(content: DayContent): boolean {
  return content.buildsReadError !== undefined && !hasContent(content);
}

type BuildsResult =
  | { kind: "posted"; ts: string }
  | { kind: "nothing" }
  | { kind: "retry"; error: string; retryAfterMs?: number };

export const runDaily = internalAction({
  args: {
    force: v.optional(v.boolean()),
    sweepOnly: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{ postedChannels: number; skippedChannels: number }> => {
    const token = process.env.SLACK_BOT_TOKEN;
    if (!token) {
      console.log("[EodCheckin] no SLACK_BOT_TOKEN — skipping");
      return { postedChannels: 0, skippedChannels: 0 };
    }

    const groups = await ctx.runQuery(internal.eodCheckin.linkedGroups, {});
    const byChannel = new Map<string, typeof groups>();
    for (const group of groups) {
      const channelGroups = byChannel.get(group.slackChannelId) ?? [];
      channelGroups.push(group);
      byChannel.set(group.slackChannelId, channelGroups);
    }

    let postedChannels = 0;
    let skippedChannels = 0;

    // A read that fails is logged and reported (see buildsNeedReread).
    const chooseBuildSnapshots = async (
      groupIds: Id<"scholarGroups">[],
      dayStartMs: number,
    ): Promise<{ snapshots: EodBuildSnapshotPost[]; error?: string }> => {
      try {
        const snapshots = await ctx.runQuery(
          internal.eodCheckin.collectBuildSnapshots,
          {
            groupIds,
            dayStartMs,
            nowMs: Math.min(dayStartMs + 24 * 60 * 60 * 1000 - 1, Date.now()),
          },
        );
        return { snapshots: snapshots.map(renderBuildSnapshotPost) };
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[EodCheckin] build screenshots unavailable: ${message}`);
        return { snapshots: [], error: message };
      }
    };

    // Fridays: the class's screen-time week. Each week is read on its own, so
    // a read that fails or runs long costs only the roundup (or, for last
    // week, only the comparison).
    const fridayScreenTimeText = async (
      groupIds: Id<"scholarGroups">[],
      dayStartMs: number,
    ): Promise<string | undefined> => {
      let thisWeek: EodWeekScreenTime | null;
      try {
        thisWeek = await ctx.runQuery(
          internal.eodCheckin.collectWeekScreenTime,
          { groupIds, dayStartMs, weeksBack: 0 },
        );
      } catch (error: unknown) {
        console.warn(
          `[EodCheckin] screen time unavailable (no roundup): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return undefined;
      }
      if (!thisWeek) return undefined;
      let lastWeek: EodWeekScreenTime | null = null;
      try {
        lastWeek = await ctx.runQuery(
          internal.eodCheckin.collectWeekScreenTime,
          { groupIds, dayStartMs, weeksBack: 1 },
        );
      } catch (error: unknown) {
        console.warn(
          `[EodCheckin] last week's screen time unavailable (no comparison): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      const text = renderWeekScreenTime(withLastWeek(thisWeek, lastWeek));
      return text ? sanitizeEodSlackText(text, siteUrl()) : undefined;
    };

    const collectDayContent = async (
      groupIds: Id<"scholarGroups">[],
      dayStartMs: number,
    ): Promise<DayContent> => {
      const builds = await chooseBuildSnapshots(groupIds, dayStartMs);
      const weekScreenTimeText = await fridayScreenTimeText(groupIds, dayStartMs);
      return {
        buildSnapshots: builds.snapshots,
        ...(builds.error === undefined ? {} : { buildsReadError: builds.error }),
        ...(weekScreenTimeText === undefined ? {} : { weekScreenTimeText }),
      };
    };

    // The screenshots go up as private files and post as ONE top-level
    // message of image blocks, so they land in order; shared files post
    // whenever Slack gets to them (live probe, 2026-11-09).
    const postBuilds = async (
      checkinId: Id<"eodCheckins">,
      channel: string,
      dateLabel: string,
      deadline: number,
    ): Promise<BuildsResult> => {
      // Re-checked now, since delivery can come hours after the choice.
      const snapshots = await ctx.runQuery(
        internal.eodCheckin.postableBuildSnapshots,
        { checkinId },
      );
      const failed = { uploads: 0 };
      const uploads = (
        await Promise.all(
          snapshots.map(async (post, index) => {
            try {
              const blob = await ctx.storage.get(post.storageId);
              const bytes = blob ? new Uint8Array(await blob.arrayBuffer()) : null;
              const mimeType = bytes ? sniffImageMime(bytes) : null;
              if (
                !bytes ||
                (mimeType !== "image/png" && mimeType !== "image/jpeg")
              ) {
                console.warn(
                  `[EodCheckin] build image ${index} for ${checkinId} is missing or not a PNG/JPEG; skipping it`,
                );
                return null;
              }
              const uploaded = await uploadFileToSlack(token, {
                bytes,
                filename: `rabbithole-build-${index}.${mimeType === "image/png" ? "png" : "jpg"}`,
                mimeType,
                title: post.title,
              });
              if (uploaded.ok && uploaded.fileId) {
                return { fileId: uploaded.fileId, post };
              }
              console.warn(
                `[EodCheckin] build image ${index} for ${checkinId} did not upload`,
              );
            } catch (error: unknown) {
              console.warn(
                `[EodCheckin] build image ${index} for ${checkinId} failed: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
            }
            failed.uploads += 1;
            return null;
          }),
        )
      ).filter((upload) => upload !== null);
      if (uploads.length === 0) {
        // Slack refusing every upload gets another try later. Pictures that
        // are gone, or no longer postable, leave nothing to post.
        return failed.uploads > 0
          ? { kind: "retry", error: "No build screenshot uploaded to Slack" }
          : { kind: "nothing" };
      }
      let error: string | undefined;
      let retryAfterMs: number | undefined;
      for (let attempt = 1; attempt <= BUILD_POST_ATTEMPTS; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, BUILD_POST_WAIT_MS));
        if (Date.now() >= deadline) {
          return { kind: "retry", error: "Builds post ran out of time" };
        }
        const posted = await postMessage(token, {
          channel,
          text: buildsPostText(dateLabel),
          blocks: buildsPostBlocks(dateLabel, uploads),
          metadata: deliveryMetadata(checkinId, "builds"),
        });
        // An accepted post without a timestamp is found by the retry's
        // history scan.
        if (posted.ok && posted.ts) return { kind: "posted", ts: posted.ts };
        error = posted.ok ? "missing timestamp" : posted.error;
        retryAfterMs = posted.retryAfterMs;
        if (error !== "invalid_blocks") break;
      }
      return {
        kind: "retry",
        error: `Slack builds post failed: ${error ?? "unknown error"}`,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      };
    };

    const postBuildsInTime = async (
      checkinId: Id<"eodCheckins">,
      channel: string,
      dateLabel: string,
    ): Promise<BuildsResult> => {
      const deadline = Date.now() + BUILD_DELIVERY_BUDGET_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        postBuilds(checkinId, channel, dateLabel, deadline),
        new Promise<BuildsResult>((resolve) => {
          timer = setTimeout(
            () => resolve({ kind: "retry", error: "Builds post ran out of time" }),
            BUILD_DELIVERY_BUDGET_MS,
          );
        }),
      ]);
      clearTimeout(timer);
      return result;
    };

    const processCheckin = async (
      checkinId: Id<"eodCheckins">,
      options: {
        content?: DayContent;
        dateLabel?: string;
        dayStartMs?: number;
      },
    ): Promise<boolean> => {
      try {
        let checkin = await ctx.runQuery(internal.eodCheckin.getCheckin, {
          checkinId,
        });
        if (
          !checkin ||
          checkin.lifecycle === "completed" ||
          checkin.lifecycle === "failed"
        ) {
          return false;
        }
        const cancel = async (reason: string): Promise<false> => {
          await ctx.runMutation(internal.eodCheckin.cancelCheckin, {
            checkinId,
            reason,
          });
          return false;
        };
        const retry = async (
          error: string,
          retryAfterMs?: number,
        ): Promise<false> => {
          await ctx.runMutation(internal.eodCheckin.scheduleRetry, {
            checkinId,
            error,
            ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
          });
          return false;
        };
        // A row the retired summary prepared: its first message may already
        // be in the channel, and nothing here can finish it.
        if (
          checkin.parentText !== undefined ||
          checkin.replyText !== undefined ||
          checkin.lifecycle === "parent_staged"
        ) {
          return await cancel(
            "Prepared by the retired end-of-day summary; not delivered",
          );
        }
        const ensureDeliveryAllowed = async (): Promise<boolean> => {
          if (
            await ctx.runQuery(internal.eodCheckin.deliveryAllowed, {
              checkinId,
            })
          ) {
            return true;
          }
          await cancel("Group enrollment changed before Slack delivery");
          return false;
        };
        if (!(await ensureDeliveryAllowed())) return false;

        if (checkin.lifecycle !== "reply_pending") {
          let content = options.content;
          if (!content) {
            const dayStartMs = checkin.dayStartMs ?? options.dayStartMs;
            if (dayStartMs === undefined) {
              return await cancel("The post's day is unknown");
            }
            content = await collectDayContent(checkin.groupIds, dayStartMs);
          }
          if (buildsNeedReread(content)) {
            return await retry(
              `Build screenshots could not be read: ${content.buildsReadError}`,
            );
          }
          if (!hasContent(content)) {
            return await cancel(
              "Nothing to post: no builds that day and no Friday screen time",
            );
          }
          const prepared = await ctx.runMutation(
            internal.eodCheckin.prepareCheckin,
            {
              checkinId,
              buildSnapshots: content.buildSnapshots,
              ...(content.weekScreenTimeText === undefined
                ? {}
                : { weekScreenTimeText: content.weekScreenTimeText }),
            },
          );
          checkin = {
            ...checkin,
            ...prepared,
            lifecycle: "reply_pending" as const,
          };
        }

        const dateLabel =
          checkin.dateLabel ?? options.dateLabel ?? checkin.dateKey;
        const hasBuilds = (checkin.buildSnapshots?.length ?? 0) > 0;
        const roundupText = checkin.weekScreenTimeText;
        let buildsTs = checkin.threadTs;
        let history: SlackMessage[] = [];
        if ((hasBuilds && !buildsTs) || roundupText) {
          // Every post comes after this row was created, so its creation
          // time bounds the scan. Not `postedAt`: a stale reclaim moves it
          // forward, past a post that already landed.
          const read = await fetchConversationHistory(token, checkin.channelId, {
            oldest: String(checkin._creationTime / 1_000),
          });
          if (!read.ok) {
            return await retry(
              `Slack reconciliation failed: ${read.error ?? "unknown error"}`,
              read.retryAfterMs,
            );
          }
          history = read.messages;
        }

        // The builds and the roundup go out independently: a part that fails
        // waits for the retry on its own, and the other still posts. Delivery
        // ids keep a retry from posting a landed part twice.
        const waiting: Array<{ error: string; retryAfterMs?: number }> = [];

        if (hasBuilds && !buildsTs) {
          buildsTs = messageWithDeliveryMetadata(
            history,
            EOD_MESSAGE_EVENT_TYPE,
            deliveryId(checkinId, "builds"),
          )?.ts;
          if (!buildsTs) {
            if (!(await ensureDeliveryAllowed())) return false;
            const result = await postBuildsInTime(
              checkinId,
              checkin.channelId,
              dateLabel,
            );
            if (result.kind === "retry") {
              waiting.push({
                error: result.error,
                ...(result.retryAfterMs === undefined
                  ? {}
                  : { retryAfterMs: result.retryAfterMs }),
              });
            }
            if (result.kind === "posted") buildsTs = result.ts;
          }
          if (buildsTs) {
            await ctx.runMutation(internal.eodCheckin.stageBuildsPost, {
              checkinId,
              threadTs: buildsTs,
            });
          }
        }

        // Fridays: the screen-time roundup is its own top-level message, so
        // teachers can talk it over in its own thread.
        let roundupPosted = false;
        let roundupTs: string | undefined;
        if (roundupText) {
          const existing = messageWithDeliveryMetadata(
            history,
            EOD_MESSAGE_EVENT_TYPE,
            deliveryId(checkinId, "screenTime"),
          );
          roundupPosted = existing !== undefined;
          roundupTs = existing?.ts;
          if (!existing) {
            if (!(await ensureDeliveryAllowed())) return false;
            const roundup = await postMessage(token, {
              channel: checkin.channelId,
              text: roundupText,
              markdown: true,
              metadata: deliveryMetadata(checkinId, "screenTime"),
            });
            if (roundup.ok) {
              roundupPosted = true;
              roundupTs = roundup.ts;
            } else {
              waiting.push({
                error: `Slack screen-time post failed: ${roundup.error ?? "unknown error"}`,
                ...(roundup.retryAfterMs === undefined
                  ? {}
                  : { retryAfterMs: roundup.retryAfterMs }),
              });
            }
          }
          // The charts follow in the roundup's thread, in their own action:
          // drawing them needs Node, and a failure there costs only the
          // pictures. It checks the thread first, so a rerun never doubles them.
          if (roundupTs) {
            await ctx.scheduler.runAfter(
              0,
              internal.eodScreenTimeCharts.postCharts,
              { checkinId, channelId: checkin.channelId, roundupTs },
            );
          }
        }

        if (waiting.length > 0) {
          const retryAfters = waiting.flatMap((part) =>
            part.retryAfterMs === undefined ? [] : [part.retryAfterMs],
          );
          await ctx.runMutation(internal.eodCheckin.scheduleRetry, {
            checkinId,
            error: waiting.map((part) => part.error).join("; "),
            ...(retryAfters.length > 0
              ? { retryAfterMs: Math.max(...retryAfters) }
              : {}),
            ...(roundupTs === undefined ? {} : { landedTs: roundupTs }),
          });
          return false;
        }

        if (!buildsTs && !roundupPosted) {
          return await cancel(
            "Nothing posted: none of the day's builds could still be shown",
          );
        }
        const threadTs = buildsTs ?? roundupTs;
        await ctx.runMutation(internal.eodCheckin.finalizeCheckin, {
          checkinId,
          ...(threadTs === undefined ? {} : { threadTs }),
        });
        return true;
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : String(error);
        console.error(
          `[EodCheckin] check-in ${checkinId} failed (continuing): ${message}`,
        );
        await ctx.runMutation(internal.eodCheckin.scheduleRetry, {
          checkinId,
          error: `End-of-day post failed: ${message}`,
        });
        return false;
      }
    };

    // This path is deliberately independent of today's date key: a 429 or an
    // ambiguous response from Monday must still reconcile Monday's posts.
    const dueRetries = await ctx.runMutation(
      internal.eodCheckin.claimDueRetries,
      {},
    );
    const retriedChannelDates = new Set(
      dueRetries.map((checkin) => `${checkin.channelId}:${checkin.dateKey}`),
    );
    const groupById = new Map(groups.map((group) => [String(group._id), group]));
    for (const checkin of dueRetries) {
      const stillLinked = checkin.groupIds.some((groupId) => {
        const group = groupById.get(String(groupId));
        return group !== undefined && group.slackChannelId === checkin.channelId;
      });
      if (!stillLinked) {
        await ctx.runMutation(internal.eodCheckin.cancelCheckin, {
          checkinId: checkin._id,
          reason: "The original channel is no longer linked to an active group",
        });
        skippedChannels += 1;
        continue;
      }
      if (
        await processCheckin(checkin._id, {
          dayStartMs: checkin.dayStartMs,
          dateLabel: checkin.dateLabel,
        })
      ) {
        postedChannels += 1;
      } else {
        skippedChannels += 1;
      }
    }

    const now = Date.now();
    if (args.sweepOnly || (isCheckinWeekend(now) && !args.force)) {
      return { postedChannels, skippedChannels };
    }

    for (const [channelId, channelGroups] of byChannel) {
      try {
        const groupIds = channelGroups.map((group) => group._id);
        // Attribute the channel to a single institution when all its groups
        // agree; that institution's timezone sets the day window and label.
        // Mixed/absent → the primary (Honolulu).
        const institutionIds = new Set(
          channelGroups.map((group) => group.institutionId),
        );
        const institutionId =
          institutionIds.size === 1
            ? institutionIds.values().next().value
            : undefined;
        const timeZone = await ctx.runQuery(
          internal.eodCheckin.institutionTimeZone,
          { institutionId: institutionId ?? null },
        );
        const dateKey = checkinDayKey(now, timeZone);
        const dateLabel = checkinDateLabel(now, timeZone);
        const dayStartMs = checkinDayStartMs(now, timeZone);
        if (retriedChannelDates.has(`${channelId}:${dateKey}`)) {
          continue;
        }
        // A day with nothing to show posts nothing and leaves no row. A day
        // whose builds could not be read is claimed, so it can try again.
        const content = await collectDayContent(groupIds, dayStartMs);
        if (!hasContent(content) && !buildsNeedReread(content)) {
          skippedChannels += 1;
          continue;
        }
        const claim = await ctx.runMutation(
          internal.eodCheckin.claimCheckin,
          {
            channelId,
            dateKey,
            groupIds,
            dayStartMs,
            dateLabel,
            institutionId,
            force: args.force,
          },
        );
        if (!claim.claimed || !claim.checkinId) {
          skippedChannels += 1;
          continue;
        }
        if (
          await processCheckin(claim.checkinId, {
            content,
            dayStartMs,
            dateLabel,
          })
        ) {
          postedChannels += 1;
        } else {
          skippedChannels += 1;
        }
      } catch (error: unknown) {
        skippedChannels += 1;
        const message =
          error instanceof Error ? error.message : String(error);
        console.error(
          `[EodCheckin] channel ${channelId} failed (continuing): ${message}`,
        );
      }
    }

    // The day's wonders ride on this run, after the day's posts so they land
    // below them, in their own action so neither can hold up the other.
    await ctx.scheduler.runAfter(0, internal.dayWonders.postForDay, {});

    return { postedChannels, skippedChannels };
  },
});
