import { assignmentInstitutionId } from "./lib/assignmentAuthority";
import { schoolSubjectOptions } from "./lib/classLink";
import { resolveUnitSubject } from "./lib/unitSubject";
import { v } from "convex/values";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { authedQuery, authedMutation } from "./lib/customFunctions";
import { requireGuardianOrStaffPreview } from "./lib/auth";
import { ROLES, isScholarAdminRole, isTeacherRole } from "./lib/roles";
import {
  requireProgramCaptureReviewAccess,
  reviewableProgramGroups,
} from "./lib/programGroupAccess";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { readSchedule } from "./lib/scheduleStore";
import { isScheduleRow } from "./lib/pushes";
import {
  assignmentResolved,
  hasBeenFiled,
  isProcessed,
  needsReview,
  openFields,
  isHandCuratedSource,
  staffOnlyWasChosen,
} from "./lib/portfolioStatus";
import { deleteMeterTakeRow, markStaffTookOver } from "./lib/decibelMeterTakes";
import {
  dateOfflineSessionByPages,
  reconcilePortfolioMaterialization,
} from "./portfolioMaterialize";
import { reconsolidateMovedNote } from "./masteryObservations";
import { clearScanAssessment } from "./portfolioAssess";
import { maybeScheduleArtifactAssessment } from "./granuleAssessment";
import {
  entryTargetsScholar,
  isLiveEntry,
  liveActivityAt,
} from "./assignments";
import {
  firstClassIdByWork,
  scheduleWorkKey,
  workSubjectName,
} from "./lib/homeworkSubject";
import { isProgramHandoutActivity } from "./lib/programHandoutAccess";
import { resolveScholarHomework } from "./activityCompletions";
import { isScholarHomeworkMark } from "./lib/activityCompletionCore";
import {
  resolveReachableActivityResources,
  unitIdForActivity,
} from "./lib/activityResourceReachability";
import { candidateGroupsForScholar } from "./lib/scholarGroupMembership";
import { getFormEntry } from "./lib/formRegistry";
import { requireCanRunOwnedAssignment } from "./lib/curriculumRun";
import {
  canUserReadScholarWork,
  requireActiveScholarAccess,
  requireScholarWorkAccess,
} from "./lib/access";
import {
  resolveInstitutionLens,
  institutionIdInLens,
  type ResolvedInstitutionLens,
} from "./lib/institutionLens";
import { timeZoneForInstitution, timeZoneForScholar } from "./lib/institutionTime";
import {
  earliestWorkDayKey,
  isDayKey,
  portfolioWorkTime,
  resolveWorkDate,
  workDateForDayKey,
} from "./lib/scanWorkDate";
import { dayKeyForTimezone } from "../shared/institutionDay";
import {
  attributedScholarIds,
} from "./lib/portfolioAttributions";
import {
  portfolioItemContainsIdentifiableMedia,
  portfolioFamilySharingEligibility,
  familyMediaReleaseStatus,
} from "./lib/schoolMediaConsent";
import { activityResourceDisplayRows } from "./lib/activityResourceDisplay";
import { normalizeDocumentHeading } from "./lib/pdfSegments";
import { plainScanFailureReason } from "./lib/scanFailureReason";
import { isIngestibleMime } from "./lib/ingestMimes";
import {
  hasSchoolOperationsAccessAtInstitution,
  schoolOperationsInstitutionIds,
} from "./lib/staffCapabilities";
// The cap is shared with the kiosk's own naming path (and the native input),
// so it lives in shared/ rather than being restated per surface.
import { LABEL_MAX_LENGTH } from "../shared/portfolioLabel";
import { effectiveActivityKind } from "../shared/appSurface";
import { portfolioSubjectSlug } from "../shared/portfolioSubject";

const LABEL_BATCH_MAX = 200;
const ASSIGNMENT_BATCH_MAX = 200;
const RECENT_LABEL_DEFAULT_LIMIT = 10;
const RECENT_LABEL_MAX_LIMIT = 50;
const RECENT_LABEL_SCAN_LIMIT = 500;

/** Action-side target validation before external scan/Drive work starts. */
export const assertSchoolOperationsForCaller = internalQuery({
  args: {
    userId: v.id("users"),
    institutionId: v.optional(v.id("institutions")),
  },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.userId);
    if (
      !user ||
      !args.institutionId ||
      !(await hasSchoolOperationsAccessAtInstitution(
        ctx,
        user,
        args.institutionId,
      ))
    ) {
      throw new Error("Forbidden: school operations access required");
    }
  },
});

/**
 * Portfolio — a scholar's body of WORK (scanned worksheets, drawings,
 * projects, photos). Sibling of `scholarDocuments`, but different in kind:
 *
 *  - scholarDocuments = sensitive ADULT source material (assessments, IEPs)
 *    that must never reach the scholar → load-bearing redaction pass.
 *  - portfolioItems   = the kid's OWN output → no redaction; we just extract
 *    a caption + any text for search/surfacing.
 *
 * The headline ingestion path is a classroom printer dropping scans into a
 * watched Google Drive folder (see `driveSync.ts`). Each scan is matched to a
 * scholar by the name written in the corner (Claude vision + `lib/scholarMatch`).
 * Confident matches auto-file; uncertain ones land in `listNeedsReview` for a
 * teacher to assign in one click.
 *
 * The filing surface (scanner inbox, attribution, labels, assignment and
 * activity tagging) is gated to scholar-admin roles: teachers, admins, and
 * operations staff (`school:operations`). BROWSING a scholar's filed work —
 * `listForScholar`, `get`, `getFileUrl` on a filed scan, `offlineSessionView`,
 * and the image of a Filed row in `scannerFeed` — is a learning-record read and
 * needs teaching standing (`requireScholarWorkAccess`): operations staff open
 * only scans still processing or needing review, see Filed rows by scholar,
 * date and filing (no image) so they can refile, and never browse portfolios. Scholars don't manage their own portfolio in this surface;
 * staff curate attribution. Operations staff do not configure Drive sync (that
 * stays curriculum-access in driveSync.ts).
 */

// ── Internal helpers ────────────────────────────────────────────────────

/** Coarse gate; every target-bound operation also checks its school below. */
function requireScholarAdmin(ctx: { user: Doc<"users"> }): Doc<"users"> {
  if (!isScholarAdminRole(ctx.user.role) && ctx.user.role !== "staff") {
    throw new Error("Forbidden: scholar-admin role required");
  }
  return ctx.user;
}

async function scannerInstitutionLens(
  ctx: QueryCtx & { user: Doc<"users"> },
  lens: ResolvedInstitutionLens,
): Promise<ResolvedInstitutionLens | null> {
  const operationsIds = await schoolOperationsInstitutionIds(ctx, ctx.user);
  if (lens.scope === "all") {
    if (operationsIds === "all") return lens;
    const allowedInstitutionIds = new Set(
      [...lens.allowedInstitutionIds].filter((institutionId) =>
        operationsIds.has(institutionId),
      ),
    );
    if (allowedInstitutionIds.size === 0) {
      return null;
    }
    return { ...lens, allowedInstitutionIds };
  }
  if (
    !lens.institution ||
    !(await hasSchoolOperationsAccessAtInstitution(
      ctx,
      ctx.user,
      lens.institution._id,
    ))
  ) {
    return null;
  }
  return lens;
}

async function canManageAssignment(
  ctx: QueryCtx & { user: Doc<"users"> },
  assignment: Doc<"assignments">,
): Promise<boolean> {
  const institutionId = await assignmentInstitutionId(ctx, assignment);
  return (
    institutionId !== null &&
    (await hasSchoolOperationsAccessAtInstitution(
      ctx,
      ctx.user,
      institutionId,
    ))
  );
}

/** The school a scan belongs to: its stamp, else its scholars' school (older
 *  rows predate the stamp). */
async function scanInstitutionId(
  ctx: QueryCtx,
  item: Doc<"portfolioItems">,
): Promise<Id<"institutions"> | null> {
  if (item.institutionId) return item.institutionId;
  for (const scholarId of await attributedScholarIds(ctx, item)) {
    const institutionId = (await ctx.db.get(scholarId))?.institutionId;
    if (institutionId) return institutionId;
  }
  return null;
}

/**
 * Filing a scan stays inside one school. The caller must reach the scan
 * (an inbox scan with no scholar yet is checked against their school), may
 * only use an assignment the filing picker would offer them, and that
 * assignment must belong to the scan's school.
 */
async function requireFilingWithinSchool(
  ctx: QueryCtx & { user: Doc<"users"> },
  item: Doc<"portfolioItems">,
  assignment: Doc<"assignments"> | null,
) {
  await requirePortfolioItemAccess(ctx, item);
  if (!assignment) return;
  if (!(await canManageAssignment(ctx, assignment))) {
    throw new Error("Forbidden: that assignment isn't at a school you run");
  }
  const assignmentSchool = await assignmentInstitutionId(ctx, assignment);
  const scanSchool = await scanInstitutionId(ctx, item);
  if (scanSchool && scanSchool !== assignmentSchool) {
    throw new Error("That assignment belongs to another school than this scan");
  }
}

// How long a thumbnail may sit "pending" before the UI stops showing a spinner
// and falls back to the file icon. Real generation is sub-second; anything this
// old means the generate action never completed (e.g. it hit the action time
// limit and was killed before its catch could mark the item "error"), so an
// eternal spinner would be a lie. A backfill can still re-drive it to "ready".
const THUMB_PENDING_STALE_MS = 5 * 60 * 1000;

/** Derive the UI thumbnail state, degrading a stuck-"pending" item (whose
 *  generate action never finished) to "error" so the card shows the file icon
 *  instead of spinning forever. A stored thumb always wins. */
function thumbStatusFor(
  r: Doc<"portfolioItems">,
): "pending" | "ready" | "error" | undefined {
  if (r.thumbStorageId) return "ready";
  if (
    r.thumbStatus === "pending" &&
    Date.now() - r._creationTime > THUMB_PENDING_STALE_MS
  ) {
    return "error";
  }
  return r.thumbStatus ?? undefined;
}

// Public list/detail shape — keep the projection in one place so list and
// review-inbox views can't drift.
function publicView(r: Doc<"portfolioItems">) {
  return {
    _id: r._id,
    _creationTime: r._creationTime,
    scholarId: r.scholarId,
    title: r.title,
    source: r.source,
    fileMimeType: r.fileMimeType,
    fileSizeBytes: r.fileSizeBytes,
    aiCaption: r.aiCaption,
    documentHeading: r.documentHeading,
    label: r.label,
    // "" (read, no subject) shows the same as never read: no subject.
    subject: r.subject || undefined,
    // The day the work was done; undefined is "Now" (dated by arrival).
    workDate: r.workDate,
    detectedName: r.detectedName,
    matchStatus: r.matchStatus,
    matchConfidence: r.matchConfidence,
    assignmentId: r.assignmentId,
    assignmentStatus: r.assignmentStatus,
    activityId: r.activityId,
    familyVisibility: r.familyVisibility,
    processingStatus: r.processingStatus,
    processingError: r.processingError,
    uploadedBy: r.uploadedBy,
    pageRange: r.pageRange,
    hasFile: r.fileStorageId != null,
    // Thumbnail state — the URL itself is resolved per-list (needs ctx.storage),
    // but the status lets the UI show a loading shimmer vs. the icon fallback.
    // A stuck-"pending" item degrades to the icon (see thumbStatusFor) so it
    // never spins forever.
    thumbStatus: thumbStatusFor(r),
  };
}

async function previewUrl(
  ctx: Pick<QueryCtx, "storage"> | Pick<MutationCtx, "storage">,
  item: Doc<"portfolioItems">,
) {
  if (item.thumbStorageId) {
    return await ctx.storage.getUrl(item.thumbStorageId);
  }
  if (item.fileStorageId && item.fileMimeType?.startsWith("image/")) {
    return await ctx.storage.getUrl(item.fileStorageId);
  }
  return null;
}

async function requirePortfolioItemAccess(
  ctx: QueryCtx & { user: Doc<"users"> },
  item: Doc<"portfolioItems">,
) {
  if (item.source === "capture_station") {
    const capture = await ctx.db
      .query("captureStationCaptures")
      .withIndex("by_portfolio_item", (q) =>
        q.eq("portfolioItemId", item._id),
      )
      .unique();
    if (!capture) throw new Error("Capture provenance is missing");
    const station = await ctx.db.get(capture.captureStationId);
    await requireProgramCaptureReviewAccess(
      ctx,
      ctx.user,
      station ? await ctx.db.get(station.scholarGroupId) : null,
    );
    return;
  }
  const scholarIds = await attributedScholarIds(ctx, item);
  if (scholarIds.length > 0) {
    for (const scholarId of scholarIds) {
      await requireActiveScholarAccess(ctx, ctx.user, scholarId);
    }
    return;
  }
  const lens = await resolveInstitutionLens(ctx, ctx.user);
  if (!institutionIdInLens(lens, item.institutionId)) {
    throw new Error("Portfolio item is outside your school");
  }
}

// ── Mutations (public, teacher + admin only) ────────────────────────────

/** Short-lived upload URL for the manual-upload path. */
export const generateUploadUrl = authedMutation({
  args: {},
  handler: async (ctx) => {
    requireScholarAdmin(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Register a manually-uploaded portfolio item. The scholar is known at
 * upload time, so it skips matching and lands as "confirmed". Extraction
 * (caption + text) still runs in the background.
 */
export const registerUpload = authedMutation({
  args: {
    scholarId: v.id("users"),
    title: v.string(),
    fileStorageId: v.id("_storage"),
    fileMimeType: v.optional(v.string()),
    fileSizeBytes: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = requireScholarAdmin(ctx);
    const scholar = await ctx.db.get(args.scholarId);
    if (!scholar) throw new Error("Scholar not found");
    await requireActiveScholarAccess(ctx, user, args.scholarId);

    const itemId = await ctx.db.insert("portfolioItems", {
      scholarId: args.scholarId,
      title: args.title.trim() || "Untitled work",
      source: "manual",
      fileStorageId: args.fileStorageId,
      fileMimeType: args.fileMimeType,
      fileSizeBytes: args.fileSizeBytes,
      matchStatus: "confirmed",
      matchConfidence: 1,
      // Manual uploads aren't part of an assignment flow — default to "none"
      // so they're fully resolved (scholar known + no assignment) and skip
      // the review queue. The teacher can still tag an assignment later.
      assignmentStatus: "none",
      uploadedBy: user._id,
      processingStatus: "pending",
      thumbStatus: "pending",
      institutionId: scholar.institutionId,
      familyVisibility: "attributed_families",
    });
    await ctx.db.insert("portfolioAttributions", {
      portfolioItemId: itemId,
      scholarId: args.scholarId,
      attributedAt: Date.now(),
      attributedBy: user._id,
    });

    await ctx.scheduler.runAfter(0, internal.portfolioActions.extractAndMatch, {
      itemId,
    });
    return { itemId };
  },
});

/**
 * Stamp `firstFiledAt` the first time an item is seen filed (both axes
 * resolved). Called on the PRE-image of every write that can un-resolve an
 * axis (so a filed scan can never leave filed-ness unrecorded) and on the
 * POST-image of every filing write (so the stamp records when it was filed).
 */
export async function stampFiledIfProcessed(
  ctx: MutationCtx,
  itemId: Id<"portfolioItems">,
): Promise<void> {
  const item = await ctx.db.get(itemId);
  if (item && item.firstFiledAt === undefined && isProcessed(item)) {
    await ctx.db.patch(itemId, { firstFiledAt: Date.now() });
  }
}

/**
 * Assign (or re-assign) a scholar to an item and mark it confirmed. This is
 * how a teacher clears the review queue, and also how they fix a bad
 * auto-match.
 */
async function setAttributionSet(
  ctx: MutationCtx & { user: Doc<"users"> },
  itemId: Id<"portfolioItems">,
  scholarIds: Id<"users">[],
) {
  const item = await ctx.db.get(itemId);
  if (!item) throw new Error("Item not found");
  await markStaffTookOver(ctx, item);
  const uniqueIds = [...new Set(scholarIds)];
  const scholars = await Promise.all(uniqueIds.map((id) => ctx.db.get(id)));
  if (scholars.some((scholar) => !scholar)) throw new Error("Scholar not found");
  if (item.source === "capture_station") {
    await requirePortfolioItemAccess(ctx, item);
  } else {
    for (const scholarId of uniqueIds) {
      await requireActiveScholarAccess(ctx, ctx.user, scholarId);
    }
    for (const scholarId of await attributedScholarIds(ctx, item)) {
      await requireActiveScholarAccess(ctx, ctx.user, scholarId);
    }
    // Clearing EVERY scholar off an attributed scan sends it back to the
    // inbox. Only teaching staff may do that: for operations staff it would
    // be a way to pull a scholar's filed work back into view. They can still
    // move a misfiled scan to a different scholar.
    const currentIds = await attributedScholarIds(ctx, item);
    if (uniqueIds.length === 0 && currentIds.length > 0) {
      for (const scholarId of currentIds) {
        if (!(await canUserReadScholarWork(ctx, ctx.user, scholarId))) {
          throw new Error(
            "Choose a scholar for this scan — only teaching staff can clear its scholars",
          );
        }
      }
    }
  }
  const institutionIds = new Set(
    scholars.map((scholar) => scholar!.institutionId).filter(Boolean).map(String),
  );
  if (institutionIds.size > 1) {
    throw new Error("All attributed scholars must belong to the same institution");
  }
  const institutionId = scholars.find((scholar) => scholar!.institutionId)
    ?.institutionId;
  if (
    item.institutionId &&
    institutionId &&
    item.institutionId !== institutionId
  ) {
    throw new Error("Scholar is not in this item's institution");
  }
  // Scanner filing records work that already happened. It may legitimately be
  // retrospective (a game-time classroom decision), so attribution does not
  // require or mutate the assignment's planned roster.
  if (item.source === "capture_station") {
    const capture = await ctx.db
      .query("captureStationCaptures")
      .withIndex("by_portfolio_item", (q) => q.eq("portfolioItemId", itemId))
      .unique();
    if (!capture) {
      throw new Error("Capture provenance is missing");
    }
    const station = await ctx.db.get(capture.captureStationId);
    const group = station ? await ctx.db.get(station.scholarGroupId) : null;
    const allowedIds = new Set(group?.scholarIds ?? []);
    if (
      !station ||
      !group ||
      uniqueIds.some((scholarId) => !allowedIds.has(scholarId))
    ) {
      throw new Error("Capture attributions must stay within its program group");
    }
  }

  // Record filed-ness BEFORE an attribution change can un-resolve it.
  await stampFiledIfProcessed(ctx, itemId);
  const existing = await ctx.db
    .query("portfolioAttributions")
    .withIndex("by_item", (q) => q.eq("portfolioItemId", itemId))
    .collect();
  const existingIds = new Set(existing.map((row) => row.scholarId));
  const nextIds = new Set(uniqueIds);
  const attributionsChanged =
    existingIds.size !== nextIds.size ||
    [...existingIds].some((scholarId) => !nextIds.has(scholarId));
  for (const row of existing) {
    if (!nextIds.has(row.scholarId)) await ctx.db.delete(row._id);
  }
  for (const scholarId of uniqueIds) {
    if (!existingIds.has(scholarId)) {
      await ctx.db.insert("portfolioAttributions", {
        portfolioItemId: itemId,
        scholarId,
        attributedAt: Date.now(),
        attributedBy: ctx.user._id,
      });
    }
  }
  await ctx.db.patch(itemId, {
    scholarId: uniqueIds[0],
    matchStatus: uniqueIds.length > 0 ? "confirmed" : "unmatched",
    ...(item.institutionId || !institutionId ? {} : { institutionId }),
  });
  await stampFiledIfProcessed(ctx, itemId);
  if (attributionsChanged) {
    await clearScanAssessment(ctx, itemId);
  }
  await reconcilePortfolioMaterialization(ctx, itemId);
}

export const setAttributions = authedMutation({
  args: {
    itemId: v.id("portfolioItems"),
    scholarIds: v.array(v.id("users")),
  },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    await setAttributionSet(ctx, args.itemId, args.scholarIds);
  },
});

export const setLabels = authedMutation({
  args: {
    itemIds: v.array(v.id("portfolioItems")),
    label: v.string(),
  },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    if (args.itemIds.length > LABEL_BATCH_MAX) {
      throw new Error(
        `Cannot label more than ${LABEL_BATCH_MAX} portfolio items at once`,
      );
    }
    const itemIds = [...new Set(args.itemIds)];

    const items = await Promise.all(itemIds.map((itemId) => ctx.db.get(itemId)));
    for (const item of items) {
      if (!item) throw new Error("Item not found");
      await requirePortfolioItemAccess(ctx, item);
    }

    const label =
      args.label.trim().slice(0, LABEL_MAX_LENGTH) || undefined;
    for (const item of items) if (item) await markStaffTookOver(ctx, item);
    for (const itemId of itemIds) {
      await ctx.db.patch(itemId, { label });
    }
    return { updated: itemIds.length };
  },
});

export const assignScholar = authedMutation({
  args: {
    itemId: v.id("portfolioItems"),
    scholarId: v.id("users"),
  },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    await setAttributionSet(ctx, args.itemId, [args.scholarId]);
  },
});

export const setFamilyVisibility = authedMutation({
  args: {
    itemId: v.id("portfolioItems"),
    familyVisibility: v.union(
      v.literal("staff_only"),
      v.literal("attributed_families"),
    ),
  },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) throw new Error("Item not found");
    await requirePortfolioItemAccess(ctx, item);
    if ((await attributedScholarIds(ctx, item)).length === 0) {
      throw new Error("Assign at least one scholar before sharing");
    }
    // Sharing a scan that has a scholar and no assignment also files it as
    // No assignment (Andy, 2026-12-10: such a scan is finished, and shares
    // like one filed that way). The family portfolio, the scholar's own
    // portfolio and parent messages read only filed scans, and an unfiled scan
    // may be a record nobody has sorted yet, so it reaches them only once a
    // staffer has looked at it and chosen to share.
    const fileAsNoAssignment =
      args.familyVisibility === "attributed_families" &&
      !assignmentResolved(item);
    if (args.familyVisibility === "attributed_families") {
      // A scan still waiting in the inbox for a scholar can't be shared.
      if (fileAsNoAssignment && needsReview(item)) {
        throw new Error("Choose a scholar before sharing");
      }
      // Filing as No assignment clears the assignment and activity, and with
      // the activity its deliverable. A scan that has either still needs a
      // staffer to choose, so ask rather than drop them.
      if (fileAsNoAssignment && (item.assignmentId || item.activityId)) {
        throw new Error(
          "Choose an assignment, or No assignment, before sharing",
        );
      }
      const scholarIds = await attributedScholarIds(ctx, item);
      const eligibility = await portfolioFamilySharingEligibility(
        ctx,
        scholarIds,
        portfolioItemContainsIdentifiableMedia(item),
      );
      if (!eligibility.allowed) {
        throw new Error(eligibility.blocker ?? "Family sharing is unavailable.");
      }
    }
    if (fileAsNoAssignment) {
      await applyPortfolioItemAssignment(ctx, item, null);
    }
    await markStaffTookOver(ctx, item);
    await ctx.db.patch(item._id, {
      familyVisibility: args.familyVisibility,
      familyVisibilitySetAt: Date.now(),
    });
  },
});

/**
 * The subjects a scan can be given: its school's class names
 * (`schoolSubjectOptions`). The upload queue's subject picker. `at` comes from
 * the client, rounded to the day, so this query never reads the clock.
 */
export const subjectOptionsForItem = authedQuery({
  args: { itemId: v.id("portfolioItems"), at: v.number() },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) return [];
    await requirePortfolioItemAccess(ctx, item);
    return await schoolSubjectOptions(
      ctx,
      (await scanInstitutionId(ctx, item)) ?? undefined,
      args.at,
    );
  },
});

/**
 * Set or clear a scan's subject (portfolioItems.subject): where the family
 * portfolio groups it when its assignment names none. It must be one of the
 * school's classes; a near miss ("Mathematics") files under the one class it
 * fits. Clearing stores "" so a later backfill leaves the choice alone.
 */
export const setSubject = authedMutation({
  args: {
    itemId: v.id("portfolioItems"),
    subject: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) throw new Error("Item not found");
    await requirePortfolioItemAccess(ctx, item);
    await markStaffTookOver(ctx, item);
    const given = args.subject?.trim() ?? "";
    if (!given) {
      await ctx.db.patch(item._id, { subject: "" });
      return;
    }
    const options = await schoolSubjectOptions(
      ctx,
      (await scanInstitutionId(ctx, item)) ?? undefined,
      Date.now(),
    );
    const resolved = resolveUnitSubject(given, options);
    if (options.length === 0 || resolved.kind !== "ok") {
      throw new Error(`“${given}” isn't one of the school's subjects`);
    }
    await ctx.db.patch(item._id, { subject: resolved.subject });
  },
});

/**
 * Set or clear the day a scan's work was done (portfolioItems.workDate): the
 * upload queue's Date row. `day` is a school-local day key (YYYY-MM-DD); null
 * is "Now", dating the work by its arrival again. Notes the observer already
 * took from the scan move to the new day with it.
 */
export const setWorkDate = authedMutation({
  args: {
    itemId: v.id("portfolioItems"),
    day: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) throw new Error("Item not found");
    await requirePortfolioItemAccess(ctx, item);
    let workDate: number | undefined;
    if (args.day !== null) {
      if (!isDayKey(args.day)) throw new Error(`“${args.day}” isn't a date`);
      const timeZone = await scanTimeZone(ctx, item);
      if (args.day > dayKeyForTimezone(Date.now(), timeZone)) {
        throw new Error("A scan can't be dated after today");
      }
      if (args.day < earliestWorkDayKey(dayKeyForTimezone(item._creationTime, timeZone))) {
        throw new Error("A scan can't be dated more than a year before it came in");
      }
      workDate = workDateForDayKey(args.day, timeZone);
    }
    await markStaffTookOver(ctx, item);
    await applyWorkDate(ctx, item, workDate);
  },
});

/** The time zone a scan's days are counted in: its school's. */
async function scanTimeZone(ctx: QueryCtx, item: Doc<"portfolioItems">): Promise<string> {
  return await timeZoneForInstitution(ctx, (await scanInstitutionId(ctx, item)) ?? undefined);
}

/**
 * Set or clear the day a scan's work was done, and move what is dated by it:
 * the scan's own notes, and the completions and rubric notes of the sessions
 * it filed into. A deliverable's `submittedAt` stays the hand-in time: rubric
 * checks use it to tell which submission they read.
 */
async function applyWorkDate(
  ctx: MutationCtx,
  item: Doc<"portfolioItems">,
  workDate: number | undefined,
): Promise<void> {
  await ctx.db.patch(item._id, { workDate });
  const at = portfolioWorkTime({ ...item, workDate });
  for (const note of await ctx.db
    .query("masteryObservations")
    .withIndex("by_portfolioItem", (q) => q.eq("portfolioItemId", item._id))
    .collect()) {
    await ctx.db.patch(note._id, {
      observedAt: at,
      // A fluency reading made with the note moves with it; a teacher's own
      // reading (setFluency) keeps the time she made it.
      ...(note.fluencyObservedAt === note.observedAt ? { fluencyObservedAt: at } : {}),
    });
    await reconsolidateMovedNote(ctx, note._id);
  }
  for (const deliverable of await ctx.db
    .query("deliverables")
    .withIndex("by_portfolioItem", (q) => q.eq("portfolioItemId", item._id))
    .collect()) {
    await dateOfflineSessionByPages(ctx, deliverable.sessionId as Id<"sessions">);
  }
}

/**
 * Resolve an item's assignment. Pass an `assignmentId` to tag it, or omit it
 * to mark the item as not belonging to any assignment ("none"). Either way the
 * assignment field becomes "filled", so the item can leave the review queue,
 * and either way it is shared with families unless a teacher chose staff only
 * (`staffOnlyWasChosen`). A capture or talk filed as "none" keeps whatever
 * sharing it had (`isHandCuratedSource`).
 */
async function applyPortfolioItemAssignment(
  ctx: MutationCtx & { user: Doc<"users"> },
  item: Doc<"portfolioItems">,
  assignment: Doc<"assignments"> | null,
) {
  await markStaffTookOver(ctx, item);
  const attributedIds = await attributedScholarIds(ctx, item);
  for (const scholarId of attributedIds) {
    await requireActiveScholarAccess(ctx, ctx.user, scholarId);
  }
  // Moving a filed scan she can't see onto an assignment she runs would open
  // it to her through canReadAsAssignmentRunner. Refuse that one move; any
  // other refile is unchanged.
  if (
    assignment &&
    hasBeenFiled(item) &&
    item.assignmentId !== assignment._id &&
    !(await canReadItemContent(ctx, item)) &&
    (await canReadAsAssignmentRunner(
      ctx,
      { ...item, assignmentId: assignment._id },
      attributedIds,
    ))
  ) {
    throw new Error(
      "Forbidden: only teaching staff can move a filed scan onto your own assignment",
    );
  }
  if (assignment) {
    // This is evidence filing, not assignment dispatch. Keep the roster intact:
    // the scan can appear with this assignment without exposing its other
    // scheduled work to a scholar who joined only for the game-time activity.
    const clearActivity =
      item.activityId != null && item.assignmentId !== assignment._id;
    await ctx.db.patch(item._id, {
      assignmentId: assignment._id,
      assignmentStatus: "confirmed",
      familyVisibility: staffOnlyWasChosen(item)
        ? "staff_only"
        : "attributed_families",
      ...(clearActivity ? { activityId: undefined } : {}),
    });
  } else {
    await ctx.db.patch(item._id, {
      assignmentId: undefined,
      assignmentStatus: "none",
      ...(isHandCuratedSource(item.source)
        ? {}
        : {
            familyVisibility: staffOnlyWasChosen(item)
              ? ("staff_only" as const)
              : ("attributed_families" as const),
          }),
      activityId: undefined,
    });
  }
  await stampFiledIfProcessed(ctx, item._id);
  await reconcilePortfolioMaterialization(ctx, item._id);
}

export const setAssignment = authedMutation({
  args: {
    itemId: v.id("portfolioItems"),
    assignmentId: v.optional(v.id("assignments")),
  },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) throw new Error("Item not found");
    const assignment = args.assignmentId
      ? await ctx.db.get(args.assignmentId)
      : null;
    if (args.assignmentId && !assignment) throw new Error("Assignment not found");
    await requireFilingWithinSchool(ctx, item, assignment);
    await applyPortfolioItemAssignment(ctx, item, assignment);
  },
});

/** Apply one assignment to a selected batch in a single transaction. */
export const setAssignments = authedMutation({
  args: {
    itemIds: v.array(v.id("portfolioItems")),
    assignmentId: v.id("assignments"),
  },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    const itemIds = [...new Set(args.itemIds)];
    if (itemIds.length > ASSIGNMENT_BATCH_MAX) {
      throw new Error(`Choose at most ${ASSIGNMENT_BATCH_MAX} scans at a time`);
    }
    const assignment = await ctx.db.get(args.assignmentId);
    if (!assignment) throw new Error("Assignment not found");
    for (const itemId of itemIds) {
      const item = await ctx.db.get(itemId);
      if (!item) throw new Error("Item not found");
      await requireFilingWithinSchool(ctx, item, assignment);
      await applyPortfolioItemAssignment(ctx, item, assignment);
    }
    return { updated: itemIds.length };
  },
});

/**
 * Set (or clear) the activity an item belongs to — the second axis within an
 * assignment. Setting it (with a resolved scholar) materializes the offline
 * project + deliverable so the scan flows into the activity's submissions and
 * any Share Back that lists it. Pass no `activityId` to clear it.
 */
export const setActivity = authedMutation({
  args: {
    itemId: v.id("portfolioItems"),
    activityId: v.optional(v.id("activities")),
  },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) throw new Error("Item not found");
    const attributedIds = await attributedScholarIds(ctx, item);
    for (const scholarId of attributedIds) {
      await requireActiveScholarAccess(ctx, ctx.user, scholarId);
    }
    if (args.activityId) {
      const activity = await ctx.db.get(args.activityId);
      if (!activity) throw new Error("Activity not found");
      // Guard the trust boundary: an activity may only be filed under the
      // item's assignment if it lives in that assignment's unit. The picker
      // already constrains this, but a direct API call must not be able to
      // materialize a deliverable whose activity/assignment span two cohorts.
      if (item.assignmentId) {
        const assignment = await ctx.db.get(item.assignmentId);
        const lesson = activity.lessonId
          ? await ctx.db.get(activity.lessonId)
          : null;
        if (!assignment || !lesson || lesson.unitId !== assignment.unitId) {
          throw new Error("Activity is not part of this assignment's unit");
        }
      }
    }
    await markStaffTookOver(ctx, item);
    await ctx.db.patch(args.itemId, { activityId: args.activityId });
    await reconcilePortfolioMaterialization(ctx, args.itemId);
  },
});

/** Hard-delete an item + its storage file (and any materialized deliverable). */
export async function deletePortfolioItem(
  ctx: MutationCtx,
  item: Doc<"portfolioItems">,
  options: {
    dismissDriveFile: boolean;
    dismissedBy?: Id<"users">;
    // The scanner inbox's Try again hands the file to a fresh placeholder.
    keepFile?: boolean;
  },
): Promise<void> {
    const itemId = item._id;
    const messageAttachmentStorageIds = new Set(
      (
        item.fileStorageId
          ? await ctx.db
              .query("parentMessageAttachments")
              .withIndex("by_storage", (q) =>
                q.eq("storageId", item.fileStorageId!),
              )
              .collect()
          : []
      ).map((attachment) => attachment.storageId),
    );
    for (const blobId of [
      options.keepFile ? undefined : item.fileStorageId,
      item.thumbStorageId,
      item.magicStorageId,
      item.magicThumbStorageId,
    ]) {
      if (!blobId) continue;
      // A sent family message is a durable record. Its portfolio-backed
      // attachment borrows this blob, so deleting the source item cannot break
      // the message it already sent.
      if (messageAttachmentStorageIds.has(blobId)) continue;
      try {
        await ctx.storage.delete(blobId);
      } catch (err) {
        console.warn(
          `[portfolio.deleteItem] storage.delete failed for ${blobId}:`,
          err
        );
      }
    }
    for (const attribution of await ctx.db
      .query("portfolioAttributions")
      .withIndex("by_item", (q) => q.eq("portfolioItemId", itemId))
      .collect()) {
      await ctx.db.delete(attribution._id);
    }
    const capture = await ctx.db
      .query("captureStationCaptures")
      .withIndex("by_portfolio_item", (q) =>
        q.eq("portfolioItemId", itemId),
      )
      .unique();
    if (capture) await ctx.db.delete(capture._id);
    await deleteMeterTakeRow(ctx, itemId);
    // Tombstone the Drive provenance BEFORE the row goes away: the folder
    // sync + watch webhook treat "file with no portfolioItems row" as unseen
    // and would re-ingest the file, resurrecting the deleted scan in the
    // inbox. See the driveFileDismissals schema comment.
    if (item.driveFileId && options.dismissDriveFile) {
      if (!options.dismissedBy) {
        throw new Error("Drive dismissal requires an actor");
      }
      const dismissed = await ctx.db
        .query("driveFileDismissals")
        .withIndex("by_driveFileId", (q) =>
          q.eq("driveFileId", item.driveFileId!),
        )
        .first();
      if (!dismissed) {
        await ctx.db.insert("driveFileDismissals", {
          driveFileId: item.driveFileId,
          institutionId: item.institutionId,
          dismissedBy: options.dismissedBy,
        });
      }
    }
    await ctx.db.delete(itemId);
    // Item is gone → reconcile tears down its offline project + deliverable
    // (the by_portfolioItem lookup still resolves the now-orphaned rows).
    await reconcilePortfolioMaterialization(ctx, itemId);
}

/** Hard-delete an item + its storage file (and any materialized deliverable). */
export const deleteItem = authedMutation({
  args: { itemId: v.id("portfolioItems") },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) return;
    await requirePortfolioItemAccess(ctx, item);
    await deletePortfolioItem(ctx, item, {
      dismissDriveFile: true,
      dismissedBy: ctx.user._id,
    });
  },
});

// ── Queries (public, teacher + admin only) ──────────────────────────────

/** Portfolio items for a scholar, newest-first. Teaching staff only. */
export const listForScholar = authedQuery({
  args: { scholarId: v.id("users") },
  handler: async (ctx, args) => {
    const user = requireScholarAdmin(ctx);
    await requireActiveScholarAccess(ctx, user, args.scholarId);
    await requireScholarWorkAccess(ctx, user, args.scholarId);
    const legacyRows = await ctx.db
      .query("portfolioItems")
      .withIndex("by_scholar", (q) => q.eq("scholarId", args.scholarId))
      .order("desc")
      .collect();
    const attributedRows = await ctx.db
      .query("portfolioAttributions")
      .withIndex("by_scholar", (q) => q.eq("scholarId", args.scholarId))
      .collect();
    const rows = new Map(legacyRows.map((row) => [row._id, row]));
    for (const attribution of attributedRows) {
      const item = await ctx.db.get(attribution.portfolioItemId);
      if (item) rows.set(item._id, item);
    }
    // Program captures belong in the uploads queue and Run page Submissions. Keeping
    // them out of the general scholar Portfolio also prevents ordinary staff
    // from receiving signed media URLs outside the program-coach capability.
    const visibleRows = [...rows.values()].filter(
      (row) => row.source !== "capture_station",
    );
    return await Promise.all(
      visibleRows.map(async (r) => ({
        ...publicView(r),
        thumbUrl: await previewUrl(ctx, r),
      })),
    );
  },
});

/**
 * Whether the caller may see this item's CONTENT — its file, thumbnail, video
 * poster, OCR text and AI caption.
 *
 *  - A scan that has never been filed (`hasBeenFiled`, sticky) is an inbox
 *    item: anyone who reached it through the scanner gate may see it, so
 *    operations staff can identify what they are triaging.
 *  - Once filed it is a scholar's work: every attributed scholar must pass
 *    `canUserReadScholarWork`. A filed scan that has since been unfiled (no
 *    attributions left) needs a teaching role — unfiling must not launder it
 *    back into the inbox (the PR #4254 review's round trip).
 *  - A scan filed to an assignment the caller runs under curriculum:run is a
 *    hand-in on that assignment, which the capability already lets her read
 *    (`canReadAsAssignmentRunner`).
 *  - Capture-station items are governed by the captures:review gate in
 *    `requirePortfolioItemAccess` alone.
 */
async function canReadItemContent(
  ctx: QueryCtx & { user: Doc<"users"> },
  item: Doc<"portfolioItems">,
  memo?: Map<Id<"users">, boolean>,
): Promise<boolean> {
  if (item.source === "capture_station") return true;
  if (!hasBeenFiled(item)) return true;
  const scholarIds = await attributedScholarIds(ctx, item);
  if (scholarIds.length === 0) return isTeacherRole(ctx.user.role);
  if (await canReadAsAssignmentRunner(ctx, item, scholarIds)) return true;
  for (const scholarId of scholarIds) {
    let readable = memo?.get(scholarId);
    if (readable === undefined) {
      readable = await canUserReadScholarWork(ctx, ctx.user, scholarId);
      memo?.set(scholarId, readable);
    }
    if (!readable) return false;
  }
  return true;
}

/**
 * The curriculum:run path into a filed scan: the scan is filed to an
 * assignment the caller OWNS and can still run, and every attributed scholar
 * is on that assignment's roster. That is a hand-in on her own run, which the
 * capability already opens (lib/curriculumRun.ts); a scan filed with no
 * assignment, to someone else's run, or to a scholar off her roster stays
 * withheld. Teachers never need this — they pass `canUserReadScholarWork`.
 */
async function canReadAsAssignmentRunner(
  ctx: QueryCtx & { user: Doc<"users"> },
  item: Doc<"portfolioItems">,
  scholarIds: Id<"users">[],
): Promise<boolean> {
  if (!item.assignmentId || isTeacherRole(ctx.user.role)) return false;
  const assignment = await ctx.db.get(item.assignmentId);
  if (!assignment || assignment.teacherId !== ctx.user._id) return false;
  const roster = new Set(assignment.scholarIds.map(String));
  if (!scholarIds.every((id) => roster.has(String(id)))) return false;
  try {
    await requireCanRunOwnedAssignment(ctx, ctx.user, assignment);
    return true;
  } catch {
    return false;
  }
}

/**
 * One item's metadata (no storage URL — see getFileUrl). Returns the OCR'd
 * text, so it follows `canReadItemContent`: teaching staff, or anyone for a
 * never-filed inbox scan. The scanner UI does not call it.
 */
export const get = authedQuery({
  args: { itemId: v.id("portfolioItems") },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item) return null;
    await requirePortfolioItemAccess(ctx, item);
    if (!(await canReadItemContent(ctx, item))) {
      throw new Error("Forbidden: teaching access required for scholar work");
    }
    return { ...publicView(item), extractedText: item.extractedText ?? null };
  },
});

/**
 * Signed URL for inline preview / download of the original file. Teaching
 * staff may open any item they can reach; operations staff only a scan that
 * has never been filed (`canReadItemContent` — the scan they are triaging).
 * For a filed scan it answers `null` rather than throwing: the inbox is
 * reactive, and a row that just got filed must not crash the panel.
 */
export const getFileUrl = authedQuery({
  args: { itemId: v.id("portfolioItems") },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    const item = await ctx.db.get(args.itemId);
    if (!item || !item.fileStorageId) return null;
    await requirePortfolioItemAccess(ctx, item);
    if (!(await canReadItemContent(ctx, item))) return null;
    return await ctx.storage.getUrl(item.fileStorageId);
  },
});

// ── Parent (guardian) read-only access ──────────────────────────────────
// Parents see their OWN child's work samples, read-only. Separate from the
// scholar-admin functions above so the guardian gate is explicit and a
// parent can never reach the scanner inbox / mutations.

async function itemFamilySharingEligibility(
  ctx: Pick<QueryCtx, "db">,
  item: Doc<"portfolioItems">,
): Promise<{ allowed: boolean; blocker: string | null }> {
  const scholarIds = await attributedScholarIds(ctx, item);
  return await portfolioFamilySharingEligibility(
    ctx,
    scholarIds,
    portfolioItemContainsIdentifiableMedia(item),
  );
}

/**
 * The COURSE a piece of family-visible work belongs to: the scholar-group
 * provenance stamped on the assignment it was filed under. Null for unfiled
 * work and for assignments that were never published through a program group.
 */
async function courseIdForAssignment(
  ctx: Pick<QueryCtx, "db">,
  assignmentId: Id<"assignments"> | undefined,
): Promise<Id<"scholarGroups"> | null> {
  if (!assignmentId) return null;
  const assignment = await ctx.db.get(assignmentId);
  return assignment?.scholarGroupId ?? null;
}

/**
 * The SUBJECT a family-visible piece of work that belongs to no course is
 * grouped under on the Portfolio tab: the give's class, then the unit's
 * subject (`workSubjectName`, lib/homeworkSubject.ts), never the unit title.
 * Null when nobody recorded a subject, which is what "Other work" holds.
 *
 * Time-independent on purpose: a portfolio is a long-lived archive, so a
 * piece of work must not change tiles when its give wraps up or the term
 * ends. The class is read from EVERY schedule row of the assignment, cleared
 * ones included, and the current-term timetable placement (which the live
 * Homework tab also consults) is not a source here. A scan doesn't record
 * which give of its activity it answers, so the class counts only when every
 * give of the activity names the same one (`firstClassIdByWork`, the rule the
 * Homework tab labels each give by); otherwise the unit's subject decides.
 *
 * Reads are per-id and per-assignment index, and only happen for work that
 * has no course. Memoized per request.
 */
function familyWorkSubjectResolver(ctx: QueryCtx) {
  const memo = new Map<string, Promise<string | null>>();
  const classIdsByAssignment = new Map<
    string,
    Promise<Map<string, Id<"classes"> | undefined>>
  >();
  const classIdsFor = (assignmentId: Id<"assignments">) => {
    let pending = classIdsByAssignment.get(assignmentId);
    if (!pending) {
      pending = ctx.db
        .query("pushes")
        .withIndex("by_assignment", (q) => q.eq("assignmentId", assignmentId))
        .collect()
        .then((rows) => firstClassIdByWork(rows.filter(isScheduleRow)));
      classIdsByAssignment.set(assignmentId, pending);
    }
    return pending;
  };
  const classIdForActivity = async (
    assignmentId: Id<"assignments">,
    activityId: Id<"activities">,
  ): Promise<Id<"classes"> | null> => {
    const classIds = await classIdsFor(assignmentId);
    const gives = (["classFocus", "homework"] as const)
      .map((mode) => scheduleWorkKey(activityId, mode))
      .filter((key) => classIds.has(key))
      .map((key) => classIds.get(key));
    const [first] = gives;
    return first && gives.every((classId) => classId === first) ? first : null;
  };
  const resolve = async (
    assignmentId: Id<"assignments"> | null,
    activityId: Id<"activities"> | null,
  ): Promise<string | null> => {
    const assignment = assignmentId ? await ctx.db.get(assignmentId) : null;
    return await workSubjectName(ctx, {
      classId:
        assignment && activityId
          ? await classIdForActivity(assignment._id, activityId)
          : null,
      activityId,
      unitId: assignment?.unitId ?? null,
    });
  };
  return (
    assignmentId: Id<"assignments"> | null | undefined,
    activityId: Id<"activities"> | null | undefined,
  ): Promise<string | null> => {
    if (!assignmentId && !activityId) return Promise.resolve(null);
    const key = `${assignmentId ?? ""}::${activityId ?? ""}`;
    let pending = memo.get(key);
    if (!pending) {
      pending = resolve(assignmentId ?? null, activityId ?? null);
      memo.set(key, pending);
    }
    return pending;
  };
}

/**
 * Every family-visible item for one child, newest first — the single
 * selection + projection both guardian portfolio surfaces read.
 *
 * Deliberately omits `scholarId` / `assignmentId` / `activityId` from `item`:
 * a family sees their child's work, never the roster or the execution graph
 * behind it (asserted in portfolio.test.ts).
 *
 * `courseId` is stamped ONLY when the child is actually part of that course.
 * Filing a scan to an assignment the child isn't in is permitted
 * (`applyPortfolioItemAssignment` keeps the roster intact on purpose), so the
 * provenance alone would otherwise advertise — and open — a group the family
 * has no claim on. Work filed to a foreign course reads as unfiled.
 *
 * `subject` is stamped only on work filed to no program group
 * (`familyWorkSubjectResolver`): course work lives behind its course tile,
 * work misfiled to a foreign program stays Other work, and everything else
 * groups under the subject it was given in. A course view passes
 * `subjects: false` — it never shows work outside its course.
 *
 * `hydrate: false` skips every `ctx.storage.getUrl` and the capture join: the
 * tile pipeline needs only `courseId`, `subject` + `_creationTime`, and
 * signing URLs for work nobody is about to look at is pure cost.
 */
async function guardianWorkEntries(
  ctx: QueryCtx,
  scholarId: Id<"users">,
  options: {
    hydrate?: boolean;
    subjects?: boolean;
    courseGroups?: Doc<"scholarGroups">[];
  } = {},
) {
  const hydrate = options.hydrate ?? true;
  const subjectFor =
    options.subjects === false ? null : familyWorkSubjectResolver(ctx);
  const courseGroupIds = new Set(
    (options.courseGroups ?? (await guardianCourseGroups(ctx, scholarId))).map(
      (group) => String(group._id),
    ),
  );
  const courseIdForItem = async (
    assignmentId: Id<"assignments"> | undefined,
  ): Promise<Id<"scholarGroups"> | null> => {
    const courseId = await courseIdForAssignment(ctx, assignmentId);
    return courseId && courseGroupIds.has(String(courseId)) ? courseId : null;
  };
  // Work filed to a program the child is NOT in reads as unfiled, never as
  // that program's subject: its class and unit are the foreign program's.
  // A scan's own subject (portfolioItems.subject, picked from the school's
  // classes) places only work with no assignment. Work filed to one takes its
  // class and unit's subject, or none: the upload queue shows a scan's own
  // subject only while it has no assignment, so staff could neither see nor
  // fix one that placed assignment work.
  const subjectForItem = async (
    assignmentId: Id<"assignments"> | undefined,
    activityId: Id<"activities"> | undefined,
    ownSubject?: string,
  ): Promise<string | null> => {
    if (!subjectFor) return null;
    if (await courseIdForAssignment(ctx, assignmentId)) return null;
    const subject =
      (await subjectFor(assignmentId, activityId)) ||
      (assignmentId ? null : ownSubject?.trim() || null);
    // Only an empty subject has no slug; that is Other work.
    return subject && portfolioSubjectSlug(subject) ? subject : null;
  };
  const legacyRows = await ctx.db
    .query("portfolioItems")
    .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
    .order("desc")
    .collect();
  const attributedRows = await ctx.db
    .query("portfolioAttributions")
    .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
    .collect();
  const rows = new Map(legacyRows.map((row) => [row._id, row]));
  for (const attribution of attributedRows) {
    const item = await ctx.db.get(attribution.portfolioItemId);
    if (item) rows.set(item._id, item);
  }
  const visibleItems = [];
  for (const item of [...rows.values()].sort(
    (a, b) => b._creationTime - a._creationTime,
  )) {
    if (
      item.familyVisibility !== "staff_only" &&
      assignmentResolved(item) &&
      (await itemFamilySharingEligibility(ctx, item)).allowed
    ) {
      visibleItems.push(item);
    }
  }
  const fileEntries = await Promise.all(
    visibleItems.map(async (item) => {
      const attributed = await attributedScholarIds(ctx, item);
      const activity = item.activityId
        ? await ctx.db.get(item.activityId)
        : null;
      // A capture-station video has no image thumbnail (previewUrl returns
      // null for it) — its poster still and duration live on the capture row.
      const capture = hydrate ? await captureForPortfolioItem(ctx, item) : null;
      const courseId = await courseIdForItem(item.assignmentId);
      return {
        activityId: item.activityId ?? null,
        item: {
          _id: item._id,
          courseId,
          subject: await subjectForItem(
            item.assignmentId,
            item.activityId,
            item.subject,
          ),
          // When the work was done (the date on the page), which orders and
          // dates it for families and the recent-days read.
          _creationTime: portfolioWorkTime(item),
          kind: "file" as const,
          title: item.title,
          fileMimeType: item.fileMimeType,
          pageRange: item.pageRange,
          aiCaption:
            attributed.length <= 1 ? (item.aiCaption ?? undefined) : undefined,
          hasFile: item.fileStorageId != null,
          fileUrl:
            hydrate && item.fileStorageId
              ? await ctx.storage.getUrl(item.fileStorageId)
              : null,
          attributionCount: attributed.length,
          activityTitle: activity?.title ?? null,
          thumbUrl: hydrate ? await previewUrl(ctx, item) : null,
          videoThumbUrl: capture?.videoThumbStorageId
            ? await ctx.storage.getUrl(capture.videoThumbStorageId)
            : null,
          videoDurationMs: capture?.videoDurationMs ?? null,
        },
      };
    }),
  );
  const sharedDeliverables = [];
  const digitalRows = await ctx.db
    .query("deliverables")
    .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
    .collect();
  for (const deliverable of digitalRows) {
    if (
      deliverable.familyVisibility === "attributed_families" &&
      deliverable.familySnapshot !== undefined &&
      deliverable.familyPublishedAt !== undefined &&
      (
        await portfolioFamilySharingEligibility(
          ctx,
          [deliverable.scholarId],
          false,
        )
      ).allowed
    ) {
      sharedDeliverables.push(deliverable);
    }
  }
  const digitalEntries = await Promise.all(
    sharedDeliverables.map(async (deliverable) => {
      const activity = await ctx.db.get(deliverable.activityId);
      const snapshot = deliverable.familySnapshot!;
      const courseId = await courseIdForItem(deliverable.assignmentId);
      return {
        activityId: deliverable.activityId,
        item: {
          _id: deliverable._id,
          courseId,
          subject: await subjectForItem(
            deliverable.assignmentId,
            deliverable.activityId,
          ),
          _creationTime: deliverable.familyPublishedAt!,
          kind: snapshot.kind,
          title: snapshot.title,
          content: snapshot.content,
          hasTutorTranscription:
            snapshot.kind === "text"
              ? (snapshot.hasTutorTranscription ?? false)
              : false,
          hasFile: false,
          fileUrl: null,
          attributionCount: 1,
          activityTitle: activity?.title ?? null,
          thumbUrl: null,
          videoThumbUrl: null,
          videoDurationMs: null,
        },
      };
    }),
  );
  return [...fileEntries, ...digitalEntries].sort(
    (a, b) => b.item._creationTime - a.item._creationTime,
  );
}

/** A guardian's read-only list of their child's portfolio items. */
/**
 * The pieces a family sees in the portfolio — exactly `listForGuardian`'s
 * list — for other family surfaces that link to them (a published report's
 * "Work in this report"). The caller does its own guardian or staff check.
 * `hydrate: false` skips file URLs when only membership is needed.
 */
export async function familyPortfolioItems(
  ctx: QueryCtx,
  scholarId: Id<"users">,
  options: { hydrate?: boolean } = {},
) {
  return (
    await guardianWorkEntries(ctx, scholarId, {
      hydrate: options.hydrate ?? true,
      subjects: false,
    })
  ).map((entry) => entry.item);
}

export const listForGuardian = authedQuery({
  args: { scholarId: v.id("users") },
  handler: async (ctx, args) => {
    // Guardian, or staff previewing the family view ("View as parent").
    await requireGuardianOrStaffPreview(ctx, args.scholarId);
    return (await guardianWorkEntries(ctx, args.scholarId)).map(
      (entry) => entry.item,
    );
  },
});

// ── Family course view ──────────────────────────────────────────────────
// A "course" is a scholarGroup that is the provenance (`scholarGroupId`) of
// assignments a child is part of — e.g. a Robotics program. Everything below
// hangs off `requireGuardianOrStaffPreview(scholarId)`: the child's own
// guardianship is the only authority, and the institution is taken from the
// child rather than assumed primary.

/**
 * Is this assignment's audience this child? The published roster
 * (`scholarIds`) is the snapshot that counts. An EMPTY roster is the
 * program-handout draft shape (`createProgramHandoutDraft` publishes with
 * `scholarIds: []` and `placeProgramHandout` stamps the roster at placement),
 * so fall back to the group's own membership rather than showing nobody.
 */
function assignmentTargetsScholar(
  assignment: Doc<"assignments">,
  group: Doc<"scholarGroups">,
  scholarId: Id<"users">,
): boolean {
  if (assignment.archivedAt) return false;
  const roster =
    assignment.scholarIds.length > 0 ? assignment.scholarIds : group.scholarIds;
  return roster.some((id) => id === scholarId);
}

/**
 * The child's LIVE sessions in one course, in schedule order. Planned-only
 * entries (`setAt` unstamped) never reach a family — same safety property the
 * scholar surfaces rely on (`isLiveEntry`).
 */
async function courseSessionsForScholar(
  ctx: QueryCtx,
  group: Doc<"scholarGroups">,
  scholarId: Id<"users">,
  now: number,
) {
  const assignments = await ctx.db
    .query("assignments")
    .withIndex("by_scholar_group", (q) => q.eq("scholarGroupId", group._id))
    .collect();
  const sessions = [];
  for (const assignment of assignments) {
    if (!assignmentTargetsScholar(assignment, group, scholarId)) continue;
    const schedule = await readSchedule(ctx, assignment);
    for (const entry of schedule) {
      if (!isLiveEntry(entry, now)) continue;
      if (!entryTargetsScholar(entry, scholarId)) continue;
      const activity = await ctx.db.get(entry.activityId);
      if (!activity || activity.archivedAt) continue;
      const isHandout = isProgramHandoutActivity(activity, assignment);
      // A lesson can be MOVED to another unit after it was scheduled. The
      // schedule entry keeps pointing at the activity, so without this the
      // session would carry a different unit's title and — worse — that
      // unit's referenced resources. A handout has no unit by construction.
      const unitId = await unitIdForActivity(ctx, activity);
      if (!isHandout && (!assignment.unitId || unitId !== assignment.unitId)) {
        continue;
      }
      const lesson = activity.lessonId
        ? await ctx.db.get(activity.lessonId)
        : null;
      const unit = unitId ? await ctx.db.get(unitId) : null;
      sessions.push({
        // The mode keeps the key unique when one activity is scheduled
        // twice in the same assignment (the schedule holds one entry per
        // activity and mode).
        key: `${assignment._id}:${entry.mode}:${activity._id}`,
        activityId: activity._id,
        // `startsAt` is when the session RUNS; `setAt` is only when a teacher
        // activated it (and `isLiveEntry` already requires it), so reading
        // `setAt` first would sort the schedule by activation order.
        scheduledAt: entry.startsAt ?? entry.setAt ?? null,
        kind: isHandout ? ("handout" as const) : ("lesson" as const),
        unitTitle: unit?.title ?? null,
        lessonTitle: lesson?.title ?? null,
        activityTitle: activity.title,
        lessonOrder: lesson?.order ?? 0,
        activityOrder: activity.order,
      });
    }
  }
  sessions.sort((a, b) => {
    if (a.scheduledAt !== b.scheduledAt) {
      if (a.scheduledAt == null) return 1;
      if (b.scheduledAt == null) return -1;
      return a.scheduledAt - b.scheduledAt;
    }
    if (a.lessonOrder !== b.lessonOrder) return a.lessonOrder - b.lessonOrder;
    if (a.activityOrder !== b.activityOrder) {
      return a.activityOrder - b.activityOrder;
    }
    return a.key.localeCompare(b.key);
  });
  return sessions;
}

/**
 * The courses a child is PART OF: the groups whose current roster holds them,
 * plus the groups whose assignments froze them into an audience (so a child
 * dropped from a roster keeps the course they actually did).
 *
 * Membership is never inferred from work provenance. Filing a scan to an
 * assignment the child isn't in is deliberately allowed
 * (`applyPortfolioItemAssignment`), so a misfiled scan would otherwise hand a
 * family an unrelated group's name, sessions and teacher materials.
 *
 * Which groups are even scanned — the child's own school, plus unstamped
 * legacy rows for a primary-school child — is the canonical rule in
 * `candidateGroupsForScholar`, not a local "no institutionId matches
 * everyone".
 */
async function guardianCourseGroups(
  ctx: QueryCtx,
  scholarId: Id<"users">,
): Promise<Doc<"scholarGroups">[]> {
  const scholar = await ctx.db.get(scholarId);
  if (!scholar) return [];
  const groups: Doc<"scholarGroups">[] = [];
  for (const group of await candidateGroupsForScholar(ctx, scholar)) {
    if (group.scholarIds.some((id) => id === scholarId)) {
      groups.push(group);
      continue;
    }
    const assignments = await ctx.db
      .query("assignments")
      .withIndex("by_scholar_group", (q) => q.eq("scholarGroupId", group._id))
      .collect();
    if (
      assignments.some(
        (assignment) =>
          !assignment.archivedAt &&
          assignment.scholarIds.some((id) => id === scholarId),
      )
    ) {
      groups.push(group);
    }
  }
  return groups;
}

/** The portal opens a child's form at `<path>?scholarId=<id>` (see
 *  GuardianFormCard), so the link the notice hands out carries the same. */
function formPathForScholar(
  formPath: string | undefined,
  scholarId: Id<"users">,
): string | null {
  return formPath ? `${formPath}?scholarId=${scholarId}` : null;
}

/** The media-release state a family can act on, plus where to act on it. */
async function guardianMediaRelease(ctx: QueryCtx, scholarId: Id<"users">) {
  const status = await familyMediaReleaseStatus(ctx, scholarId);
  return {
    status,
    formPath:
      status === "not_granted" || status === "form_missing"
        ? formPathForScholar(
            getFormEntry("extended_education_visiting_student")?.formPath,
            scholarId,
          )
        : null,
  };
}

/**
 * The family portal's Portfolio landing: one tile per course this child is
 * part of, one per subject the rest of their work was given in, plus the
 * count of work with neither (the "Other work" tile).
 */
export const coursesForGuardian = authedQuery({
  args: { scholarId: v.id("users") },
  handler: async (ctx, args) => {
    await requireGuardianOrStaffPreview(ctx, args.scholarId);
    const groups = await guardianCourseGroups(ctx, args.scholarId);
    // Tiles are counts and timestamps — no signed URLs.
    const entries = await guardianWorkEntries(ctx, args.scholarId, {
      hydrate: false,
      courseGroups: groups,
    });
    const now = Date.now();
    const courses = [];
    for (const group of groups) {
      const inCourse = entries.filter(
        (entry) => entry.item.courseId === group._id,
      );
      const sessions = await courseSessionsForScholar(
        ctx,
        group,
        args.scholarId,
        now,
      );
      // A homeroom or routing group the child merely belongs to is not a
      // course: a tile needs a live session or a piece of work behind it.
      if (inCourse.length === 0 && sessions.length === 0) continue;
      courses.push({
        groupId: group._id,
        name: group.name,
        emoji: group.emoji ?? null,
        latestWorkAt:
          inCourse.length > 0
            ? Math.max(...inCourse.map((entry) => entry.item._creationTime))
            : null,
        workCount: inCourse.length,
        sessionCount: sessions.length,
      });
    }
    courses.sort((a, b) => {
      if (a.latestWorkAt !== b.latestWorkAt) {
        if (a.latestWorkAt == null) return 1;
        if (b.latestWorkAt == null) return -1;
        return b.latestWorkAt - a.latestWorkAt;
      }
      return a.name.localeCompare(b.name);
    });
    // Subjects group case- and punctuation-insensitively (the same slug the
    // portal links to), named by the most recent work's spelling.
    const subjectsBySlug = new Map<
      string,
      { slug: string; name: string; latestWorkAt: number; workCount: number }
    >();
    for (const entry of entries) {
      if (entry.item.courseId != null || entry.item.subject == null) continue;
      const slug = portfolioSubjectSlug(entry.item.subject);
      const existing = subjectsBySlug.get(slug);
      if (existing) {
        existing.workCount += 1;
        continue;
      }
      // Entries are newest first, so the first one seen is the latest.
      subjectsBySlug.set(slug, {
        slug,
        name: entry.item.subject,
        latestWorkAt: entry.item._creationTime,
        workCount: 1,
      });
    }
    const subjects = [...subjectsBySlug.values()].sort(
      (a, b) => b.latestWorkAt - a.latestWorkAt || a.name.localeCompare(b.name),
    );
    return {
      courses,
      subjects,
      otherWorkCount: entries.filter(
        (entry) => entry.item.courseId == null && entry.item.subject == null,
      ).length,
      mediaRelease: await guardianMediaRelease(ctx, args.scholarId),
    };
  },
});

/**
 * One course, for one family: the child's live sessions in schedule order,
 * each carrying their own shared work and the teacher's family-visible
 * materials. `course` is null — not an error — when the child is not part of
 * this course (or the URL carried junk), so the portal can render a plain
 * "not found" for a stale link.
 *
 * `mediaRelease` rides along so the course view never has to re-run the whole
 * tile pipeline just to know whether to show the consent notice; it is
 * returned on the null branch too, which is what `/parent/portfolio/other`
 * reads.
 *
 * `groupId` is a plain string: `/parent/portfolio/<junk>` would otherwise be
 * rejected by the `v.id` validator before the handler and throw at the family.
 *
 * Teacher materials are NOT media-consent gated: they are the program's own
 * handouts, not a picture of a child. The child's work is (through
 * `guardianWorkEntries`).
 */
export const courseForGuardian = authedQuery({
  args: { scholarId: v.id("users"), groupId: v.string() },
  handler: async (ctx, args) => {
    await requireGuardianOrStaffPreview(ctx, args.scholarId);
    const mediaRelease = await guardianMediaRelease(ctx, args.scholarId);
    const groupId = ctx.db.normalizeId("scholarGroups", args.groupId);
    if (!groupId) return { course: null, mediaRelease };
    const groups = await guardianCourseGroups(ctx, args.scholarId);
    const group = groups.find((candidate) => candidate._id === groupId);
    if (!group) return { course: null, mediaRelease };
    const entries = await guardianWorkEntries(ctx, args.scholarId, {
      subjects: false,
      courseGroups: groups,
    });

    const now = Date.now();
    const scheduled = await courseSessionsForScholar(
      ctx,
      group,
      args.scholarId,
      now,
    );
    const courseWork = entries.filter(
      (entry) => entry.item.courseId === group._id,
    );
    // One item files under the FIRST session that runs its activity, so a
    // repeated activity can't show the same work twice.
    const filed = new Set<string>();
    const sessions = [];
    for (const session of scheduled) {
      const work = courseWork.filter(
        (entry) =>
          entry.activityId === session.activityId &&
          !filed.has(String(entry.item._id)),
      );
      for (const entry of work) filed.add(String(entry.item._id));
      const { all } = await resolveReachableActivityResources(
        ctx,
        session.activityId,
      );
      const resources = await Promise.all(
        all
          .filter((resource) => resource.familyVisibility === "families")
          .map(async (resource) => ({
            _id: resource._id,
            title: resource.title,
            source: resource.source.kind,
            url:
              resource.source.kind === "file"
                ? await ctx.storage.getUrl(resource.source.fileStorageId)
                : resource.source.url,
            mimeType:
              resource.source.kind === "file" ? resource.source.mimeType : null,
            fileName:
              resource.source.kind === "file" ? resource.source.fileName : null,
          })),
      );
      sessions.push({
        key: session.key,
        scheduledAt: session.scheduledAt,
        kind: session.kind,
        unitTitle: session.unitTitle,
        lessonTitle: session.lessonTitle,
        activityTitle: session.activityTitle,
        work: work.map((entry) => entry.item),
        resources,
      });
    }
    return {
      course: {
        groupId: group._id,
        name: group.name,
        emoji: group.emoji ?? null,
        sessions,
        otherWork: courseWork
          .filter((entry) => !filed.has(String(entry.item._id)))
          .map((entry) => entry.item),
      },
      mediaRelease,
    };
  },
});

/** Signed file URL for a guardian, scoped to their own child's item. */
export const getFileUrlForGuardian = authedQuery({
  args: { itemId: v.id("portfolioItems") },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (
      !item ||
      !item.fileStorageId ||
      item.familyVisibility === "staff_only" ||
      !assignmentResolved(item) ||
      !(await itemFamilySharingEligibility(ctx, item)).allowed
    ) {
      return null;
    }
    const guardianChildren = await ctx.db
      .query("guardianships")
      .withIndex("by_parent", (q) => q.eq("parentUserId", ctx.user._id))
      .collect();
    const attributed = new Set((await attributedScholarIds(ctx, item)).map(String));
    if (!guardianChildren.some((link) => attributed.has(String(link.scholarUserId)))) {
      throw new Error("Forbidden");
    }
    return await ctx.storage.getUrl(item.fileStorageId);
  },
});

// ── Scholar (self) read-only access ─────────────────────────────────────
// The portfolio is the kid's own body of work — they can SEE it (it's the
// "things you've made" section of My Learning; review/learner-parent-
// pedagogy.md). Curation (attribution, deletion, the scanner inbox) stays
// scholar-admin via the functions above.

/** What a scholar may see of their own portfolio, newest first. */
export async function visiblePortfolioItems(
  ctx: Pick<QueryCtx, "db">,
  scholarId: Id<"users">,
): Promise<Doc<"portfolioItems">[]> {
  const legacyRows = await ctx.db
    .query("portfolioItems")
    .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
    .order("desc")
    .collect();
  const attributedRows = await ctx.db
    .query("portfolioAttributions")
    .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
    .collect();
  const rows = new Map(legacyRows.map((row) => [row._id, row]));
  for (const attribution of attributedRows) {
    const item = await ctx.db.get(attribution.portfolioItemId);
    if (item) rows.set(item._id, item);
  }
  return [...rows.values()]
    .filter(assignmentResolved)
    .sort((a, b) => b._creationTime - a._creationTime);
}

/** The current scholar's own portfolio items, read-only, with thumbnails. */
export const listForSelf = authedQuery({
  args: {},
  handler: async (ctx) => {
    // Placed and ordered by when the work was done, as the family sees it.
    const visibleItems = (await visiblePortfolioItems(ctx, ctx.user._id)).sort(
      (a, b) => portfolioWorkTime(b) - portfolioWorkTime(a),
    );
    return await Promise.all(
      visibleItems.map(async (item) => {
          const attributionCount = (await attributedScholarIds(ctx, item)).length;
          return {
            _id: item._id,
            _creationTime: portfolioWorkTime(item),
            title: item.title,
            fileMimeType: item.fileMimeType,
            hasFile: item.fileStorageId != null,
            attributionCount,
            thumbUrl: await previewUrl(ctx, item),
          };
        }),
    );
  },
});

/** Signed file URL for the scholar's own item. */
export const getFileUrlForSelf = authedQuery({
  args: { itemId: v.id("portfolioItems") },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item || !item.fileStorageId || !assignmentResolved(item)) {
      return null;
    }
    if (
      !(await attributedScholarIds(ctx, item)).some(
        (scholarId) => scholarId === ctx.user._id,
      )
    ) {
      throw new Error("Forbidden");
    }
    return await ctx.storage.getUrl(item.fileStorageId);
  },
});

/**
 * Scanner feed for the inbox panel: every processed-pipeline item split into
 * "To Review" (no scholar yet) and "Processed" (has a scholar, with or without
 * an assignment). Each item is enriched with the resolved scholar name +
 * assignment title and which fields are still open, so the panel can render
 * the right pickers without extra round-trips.
 */
function enrich(
  r: Doc<"portfolioItems">,
  scholarName: string | null,
  assignmentTitle: string | null,
  activityTitle: string | null,
) {
  return {
    ...publicView(r),
    scholarName,
    assignmentTitle,
    activityTitle,
    open: openFields(r),
  };
}

function institutionValuesForLens(
  lens: ResolvedInstitutionLens,
): (Id<"institutions"> | undefined)[] | null {
  if (lens.scope === "all") {
    if (lens.isAdmin) return null;
    const institutionIds = [...lens.allowedInstitutionIds];
    return lens.primaryInstitution &&
      lens.allowedInstitutionIds.has(lens.primaryInstitution._id)
      ? [...institutionIds, undefined]
      : institutionIds;
  }
  if (!lens.institution) return [];
  return lens.institution._id === lens.primaryInstitution?._id
    ? [lens.institution._id, undefined]
    : [lens.institution._id];
}

export const listRecentLabels = authedQuery({
  // Same scope inputs as scannerFeed/scannerCounts (#2448): the institution
  // `scope` (platform-admin school switcher) and the optional `programGroupId`
  // sub-scope. Recent labels MUST be drawn from exactly the queue population
  // the caller already sees, not a second independently-scoped scan.
  args: {
    limit: v.optional(v.number()),
    scope: v.optional(v.string()),
    programGroupId: v.optional(v.id("scholarGroups")),
  },
  handler: async (ctx, args) => {
    // Reuse the scanner queue's scope resolution + row filter so three failure
    // modes are structurally impossible rather than re-guarded here:
    //   (a) cross-tenant — an admin viewing school B via `scope` reads B's
    //       lens, never the caller's default (primary) school;
    //   (b) capture-label leak — a staffer without captures:review has an
    //       empty reviewable-group set, so no capture-station rows survive
    //       `filterScannerScope`;
    //   (c) dead-for-target — a captures:review-only coach has no school-
    //       operations (ordinary) lens but still gets their reviewable group's
    //       capture labels through the same capture-station scoping.
    const scope = await resolveScannerScope(ctx, args);
    if (!scope.ordinaryLens && scope.reviewableGroups.length === 0) {
      return [];
    }

    const requestedLimit =
      typeof args.limit === "number" && Number.isFinite(args.limit)
        ? Math.floor(args.limit)
        : RECENT_LABEL_DEFAULT_LIMIT;
    const limit = Math.max(
      1,
      Math.min(RECENT_LABEL_MAX_LIMIT, requestedLimit),
    );

    const candidates = await takeNewestScannerRows(
      ctx,
      scope.lens,
      RECENT_LABEL_SCAN_LIMIT,
    );
    const rows = await filterScannerScope(ctx, candidates, scope);

    const labels: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const label = row.label?.trim();
      if (!label || seen.has(label)) continue;
      seen.add(label);
      labels.push(label);
      if (labels.length === limit) break;
    }
    return labels;
  },
});

function newestRows(
  groups: Doc<"portfolioItems">[][],
  limit: number,
): Doc<"portfolioItems">[] {
  const rows = new Map(
    groups.flat().map((row) => [row._id, row]),
  );
  return [...rows.values()]
    .sort((a, b) => b._creationTime - a._creationTime)
    .slice(0, limit);
}

/**
 * Newest portfolio rows within the caller's institution lens — the candidate
 * pool for recent-label extraction. Mirrors the by-institution reads the
 * scanner feed uses (an "all"-scope admin reads across every institution),
 * so the subsequent `filterScannerScope` narrows to exactly the queue's
 * population. Returned newest-first.
 */
async function takeNewestScannerRows(
  ctx: Pick<QueryCtx, "db">,
  lens: ResolvedInstitutionLens,
  limit: number,
): Promise<Doc<"portfolioItems">[]> {
  const institutionValues = institutionValuesForLens(lens);
  if (institutionValues === null) {
    return await ctx.db.query("portfolioItems").order("desc").take(limit);
  }
  return newestRows(
    await Promise.all(
      institutionValues.map((institutionId) =>
        ctx.db
          .query("portfolioItems")
          .withIndex("by_institution", (q) =>
            q.eq("institutionId", institutionId),
          )
          .order("desc")
          .take(limit),
      ),
    ),
    limit,
  );
}

async function takeByProcessingStatus(
  ctx: Pick<QueryCtx, "db">,
  lens: ResolvedInstitutionLens,
  status: Doc<"portfolioItems">["processingStatus"],
  limit: number,
) {
  const institutionValues = institutionValuesForLens(lens);
  if (institutionValues === null) {
    return await ctx.db
      .query("portfolioItems")
      .withIndex("by_processingStatus", (q) => q.eq("processingStatus", status))
      .order("desc")
      .take(limit);
  }
  return newestRows(
    await Promise.all(
      institutionValues.map((institutionId) =>
        ctx.db
          .query("portfolioItems")
          .withIndex("by_institution_processing_status", (q) =>
            q
              .eq("institutionId", institutionId)
              .eq("processingStatus", status),
          )
          .order("desc")
          .take(limit),
      ),
    ),
    limit,
  );
}

async function takeByProcessingMatch(
  ctx: Pick<QueryCtx, "db">,
  lens: ResolvedInstitutionLens,
  matchStatus: Doc<"portfolioItems">["matchStatus"],
  limit: number,
) {
  const institutionValues = institutionValuesForLens(lens);
  if (institutionValues === null) {
    return await ctx.db
      .query("portfolioItems")
      .withIndex("by_processing_match", (q) =>
        q.eq("processingStatus", "ready").eq("matchStatus", matchStatus),
      )
      .order("desc")
      .take(limit);
  }
  return newestRows(
    await Promise.all(
      institutionValues.map((institutionId) =>
        ctx.db
          .query("portfolioItems")
          .withIndex("by_institution_processing_match", (q) =>
            q
              .eq("institutionId", institutionId)
              .eq("processingStatus", "ready")
              .eq("matchStatus", matchStatus),
          )
          .order("desc")
          .take(limit),
      ),
    ),
    limit,
  );
}

type ScannerScope = {
  lens: ResolvedInstitutionLens;
  ordinaryLens: ResolvedInstitutionLens | null;
  captureStationIds: Set<Id<"captureStations">>;
  programGroupId: Id<"scholarGroups"> | undefined;
  reviewableGroups: Array<{ groupId: Id<"scholarGroups">; label: string }>;
};

async function resolveScannerScope(
  ctx: QueryCtx & { user: Doc<"users"> },
  args: { scope?: string; programGroupId?: Id<"scholarGroups"> },
): Promise<ScannerScope> {
  const lens = await resolveInstitutionLens(ctx, ctx.user, args.scope);
  const groups = await reviewableProgramGroups(ctx, ctx.user, args.scope);
  const scopedGroups = args.programGroupId
    ? groups.filter((group) => group._id === args.programGroupId)
    : groups;
  if (args.programGroupId && scopedGroups.length === 0) {
    throw new Error("Program group is not available.");
  }
  const stations = await Promise.all(
    scopedGroups.map((group) =>
      ctx.db
        .query("captureStations")
        .withIndex("by_group", (q) => q.eq("scholarGroupId", group._id))
        .unique(),
    ),
  );
  return {
    lens,
    ordinaryLens: args.programGroupId
      ? null
      : await scannerInstitutionLens(ctx, lens),
    captureStationIds: new Set(
      stations.flatMap((station) => (station ? [station._id] : [])),
    ),
    programGroupId: args.programGroupId,
    reviewableGroups: groups.map((group) => ({
      groupId: group._id,
      label: group.name,
    })),
  };
}

/** The roster a capture may be retagged against: its station's group. */
async function captureStationRosterIds(
  ctx: Pick<QueryCtx, "db">,
  capture: Doc<"captureStationCaptures">,
) {
  const station = await ctx.db.get(capture.captureStationId);
  const group = station ? await ctx.db.get(station.scholarGroupId) : null;
  return group?.scholarIds ?? [];
}

async function captureForPortfolioItem(
  ctx: Pick<QueryCtx, "db">,
  item: Doc<"portfolioItems">,
) {
  return item.source === "capture_station"
    ? await ctx.db
        .query("captureStationCaptures")
        .withIndex("by_portfolio_item", (q) =>
          q.eq("portfolioItemId", item._id),
        )
        .unique()
    : null;
}

async function filterScannerScope(
  ctx: Pick<QueryCtx, "db">,
  rows: Doc<"portfolioItems">[],
  scope: ScannerScope,
) {
  const matches = await Promise.all(
    rows.map(async (item) => {
      if (item.source === "capture_station") {
        const capture = await captureForPortfolioItem(ctx, item);
        return (
          !!capture && scope.captureStationIds.has(capture.captureStationId)
        );
      }
      return (
        !scope.programGroupId &&
        scope.ordinaryLens !== null &&
        institutionIdInLens(scope.ordinaryLens, item.institutionId)
      );
    }),
  );
  return rows.filter((_, index) => matches[index]);
}

// ── Scans that couldn't be read ─────────────────────────────────────────
//
// Two places hold a scan that failed for good, and before 2026-11-24 neither
// reached a person: a folder-sync file that used every automatic retry
// (`driveFileIngestions`, status "failed" with no `retryAt`, and no portfolio
// item at all), and an upload / photo / Drive pick whose placeholder errored
// (`portfolioItems`, processingStatus "error"). The inbox's "Couldn't read"
// section is the one rendering of both, newest first, until someone retries
// or deletes each one.

const FAILED_SCAN_LIMIT = 25;
const RETRYABLE_ITEM_SOURCES = new Set<Doc<"portfolioItems">["source"]>([
  "google_drive",
  "upload",
  "photo",
]);

function isDeadLettered(row: Doc<"driveFileIngestions">): boolean {
  return row.status === "failed" && row.retryAt == null;
}

async function takeDeadLetteredDriveFiles(
  ctx: Pick<QueryCtx, "db">,
  lens: ResolvedInstitutionLens,
  limit: number,
): Promise<Doc<"driveFileIngestions">[]> {
  // A platform admin's "all" lens reads every school one by one, so one
  // school's backlog can't crowd the others out of a single index range.
  const institutionValues =
    institutionValuesForLens(lens) ?? [
      ...(await ctx.db.query("institutions").collect()).map((i) => i._id),
      undefined,
    ];
  const groups = await Promise.all(
    institutionValues.map((institutionId) =>
      ctx.db
        .query("driveFileIngestions")
        .withIndex("by_status_institution", (q) =>
          q.eq("status", "failed").eq("institutionId", institutionId),
        )
        .order("desc")
        .take(limit * 4),
    ),
  );
  const deadLettered = groups.flat().filter(isDeadLettered);
  const unhandled = await Promise.all(
    deadLettered.map(async (row) => !(await driveFileHandled(ctx, row.driveFileId))),
  );
  return deadLettered
    .filter((_, index) => unhandled[index])
    .sort((a, b) => b._creationTime - a._creationTime)
    .slice(0, limit);
}

/**
 * A dead-lettered claim can sit beside items for the same file (segments a
 * failed attempt managed to write, or a later Drive pick) or a deletion
 * tombstone. Those items are in the inbox already, or someone deleted them on
 * purpose, so the claim is neither shown nor retryable: a retry would bring
 * back a deleted scan or duplicate segments.
 */
async function driveFileHandled(
  ctx: Pick<QueryCtx, "db">,
  driveFileId: string,
): Promise<boolean> {
  const item = await ctx.db
    .query("portfolioItems")
    .withIndex("by_driveFileId", (q) => q.eq("driveFileId", driveFileId))
    .first();
  if (item) return true;
  const dismissal = await ctx.db
    .query("driveFileDismissals")
    .withIndex("by_driveFileId", (q) => q.eq("driveFileId", driveFileId))
    .first();
  return dismissal !== null;
}

/**
 * An errored placeholder whose scan landed anyway: the stale sweep marked it
 * "error" while the read was still finishing, so its file (or its Drive file)
 * now also belongs to real items. It is not a failure, and deleting it would
 * delete a live item's file, so it stays out of the section.
 */
async function erroredItemWasSuperseded(
  ctx: Pick<QueryCtx, "db">,
  item: Doc<"portfolioItems">,
): Promise<boolean> {
  if (item.fileStorageId) {
    const sharers = await ctx.db
      .query("portfolioItems")
      .withIndex("by_file_storage", (q) => q.eq("fileStorageId", item.fileStorageId))
      .take(2);
    if (sharers.some((other) => other._id !== item._id)) return true;
  }
  if (item.driveFileId) {
    const siblings = await ctx.db
      .query("portfolioItems")
      .withIndex("by_driveFileId", (q) => q.eq("driveFileId", item.driveFileId))
      .take(2);
    if (siblings.some((other) => other._id !== item._id)) return true;
  }
  return false;
}

/** An errored item can be read again only from its own stored file. */
async function canRetryErroredItem(
  ctx: Pick<QueryCtx, "db">,
  item: Doc<"portfolioItems">,
): Promise<boolean> {
  return (
    item.processingStatus === "error" &&
    RETRYABLE_ITEM_SOURCES.has(item.source) &&
    !!item.fileStorageId &&
    (await ctx.db.system.get(item.fileStorageId)) !== null &&
    !(await erroredItemWasSuperseded(ctx, item))
  );
}

async function failedScansInScope(
  ctx: Pick<QueryCtx, "db">,
  scope: ScannerScope,
) {
  // Folder-sync scans belong to a school's own inbox, never a program
  // group's, so a program-group scope (ordinaryLens null) sees none of them.
  const driveRows = scope.ordinaryLens
    ? await takeDeadLetteredDriveFiles(ctx, scope.ordinaryLens, FAILED_SCAN_LIMIT)
    : [];
  const erroredRows = await filterScannerScope(
    ctx,
    await takeByProcessingStatus(ctx, scope.lens, "error", FAILED_SCAN_LIMIT),
    scope,
  );
  const superseded = await Promise.all(
    erroredRows.map((item) => erroredItemWasSuperseded(ctx, item)),
  );
  const itemRows = erroredRows.filter((_, index) => !superseded[index]);
  const failed = [
    ...driveRows.map((row) => ({
      kind: "drive" as const,
      ingestionId: row._id,
      fileName: row.fileName ?? "Scan from the scanner folder",
      receivedAt: row._creationTime,
      reason: plainScanFailureReason(row.failureReason),
      canRetry: true,
    })),
    ...(await Promise.all(
      itemRows.map(async (item) => ({
        kind: "item" as const,
        itemId: item._id,
        fileName: item.title,
        receivedAt: item._creationTime,
        reason: plainScanFailureReason(item.processingError),
        canRetry: await canRetryErroredItem(ctx, item),
      })),
    )),
  ];
  return failed
    .sort((a, b) => b.receivedAt - a.receivedAt)
    .slice(0, FAILED_SCAN_LIMIT);
}

/**
 * The same gate as the card itself: operations access at the scan's school,
 * through the inbox's own lens (so a platform admin's school switcher works).
 * Returns that lens.
 */
async function requireFailedScanScope(
  ctx: QueryCtx & { user: Doc<"users"> },
  institutionId: Id<"institutions"> | undefined,
  scopeArg: string | undefined,
): Promise<ResolvedInstitutionLens> {
  requireScholarAdmin(ctx);
  const scope = await resolveScannerScope(ctx, { scope: scopeArg });
  if (!scope.ordinaryLens || !institutionIdInLens(scope.ordinaryLens, institutionId)) {
    throw new Error("That scan is outside your school.");
  }
  return scope.ordinaryLens;
}

/** The dead-lettered claim a scanner-inbox caller may act on, or a throw. */
async function requireFailedDriveFileAccess(
  ctx: QueryCtx & { user: Doc<"users"> },
  ingestionId: Id<"driveFileIngestions">,
  scopeArg: string | undefined,
): Promise<Doc<"driveFileIngestions">> {
  const row = await ctx.db.get(ingestionId);
  if (!row || !isDeadLettered(row)) {
    throw new Error("That scan is no longer waiting to be retried.");
  }
  await requireFailedScanScope(ctx, row.institutionId, scopeArg);
  return row;
}

/**
 * "Try again" on a folder-sync scan that ran out of retries. Makes its claim
 * claimable now (attempts are kept, so a failure dead-letters it straight
 * back into the inbox) and hands it to `driveSync.retryDriveFile`, which
 * reads it with the folder's own Drive identity, so the person pressing the
 * button needs no Google account of their own.
 */
export const retryFailedDriveFile = authedMutation({
  args: {
    ingestionId: v.id("driveFileIngestions"),
    scope: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await requireFailedDriveFileAccess(ctx, args.ingestionId, args.scope);
    if (await driveFileHandled(ctx, row.driveFileId)) {
      throw new Error("That scan is already in the inbox, or was deleted.");
    }
    await ctx.db.patch(row._id, { retryAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.driveSync.retryDriveFile, {
      institutionId: row.institutionId,
      driveFileId: row.driveFileId,
    });
  },
});

/**
 * Delete a folder-sync scan that couldn't be read. The tombstone keeps the
 * folder sync from picking the file up again (the same rule as deleting an
 * item); a deliberate Drive pick still imports it.
 */
export const removeFailedDriveFile = authedMutation({
  args: {
    ingestionId: v.id("driveFileIngestions"),
    scope: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const row = await requireFailedDriveFileAccess(ctx, args.ingestionId, args.scope);
    const dismissed = await ctx.db
      .query("driveFileDismissals")
      .withIndex("by_driveFileId", (q) => q.eq("driveFileId", row.driveFileId))
      .first();
    if (!dismissed) {
      await ctx.db.insert("driveFileDismissals", {
        driveFileId: row.driveFileId,
        institutionId: row.institutionId,
        dismissedBy: ctx.user._id,
      });
    }
    await ctx.db.delete(row._id);
  },
});

/**
 * "Try again" on an upload, photo or Drive pick that errored. The errored row
 * is swapped for a fresh placeholder on the same stored file, so the inbox's
 * in-progress spinner and the stale sweep (both keyed on creation time) treat
 * it as the new attempt it is. Deleting the inbox row is the other way out
 * (`deleteItem`).
 */
export const retryFailedItem = authedMutation({
  args: {
    itemId: v.id("portfolioItems"),
    scope: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item || item.processingStatus !== "error") {
      throw new Error("That scan is no longer waiting to be retried.");
    }
    const lens = await requireFailedScanScope(ctx, item.institutionId, args.scope);
    if (!(await canRetryErroredItem(ctx, item)) || !item.fileStorageId) {
      throw new Error("This scan’s file is gone. Delete it and upload it again.");
    }
    const source = item.source as "google_drive" | "upload" | "photo";
    // A legacy row with no school rides the primary school, as it does in the
    // inbox, so the re-read matches against that roster rather than every one.
    const institutionId = item.institutionId ?? lens.primaryInstitution?._id;
    const placeholderItemId = await insertPlaceholderRow(ctx, {
      source,
      title: item.title,
      fileStorageId: item.fileStorageId,
      fileMimeType: item.fileMimeType,
      fileSizeBytes: item.fileSizeBytes,
      driveFileId: item.driveFileId,
      uploadedBy: item.uploadedBy ?? ctx.user._id,
      institutionId,
    });
    // The usual teardown (attributions, a filing made mid-read, thumbnails),
    // minus the file, which the new placeholder now owns. No tombstone: this
    // is the same scan coming back.
    await deletePortfolioItem(ctx, item, { dismissDriveFile: false, keepFile: true });
    await ctx.scheduler.runAfter(0, internal.portfolioActions.ingestScan, {
      source,
      driveFileId: item.driveFileId,
      originalStorageId: item.fileStorageId,
      fileMimeType: item.fileMimeType,
      title: item.title,
      placeholderItemId,
      institutionId,
    });
  },
});

export const scannerFeed = authedQuery({
  args: {
    scope: v.optional(v.string()),
    programGroupId: v.optional(v.id("scholarGroups")),
  },
  handler: async (ctx, args) => {
    // Institution lens: the inbox is per-institution, so a teacher only triages
    // their own school's scans. platform_admin can switch schools via `scope`;
    // legacy rows (no institutionId) ride the primary school so nothing that
    // predates the backfill vanishes.
    const scope = await resolveScannerScope(ctx, args);
    if (!scope.ordinaryLens && scope.reviewableGroups.length === 0) {
      throw new Error("Forbidden: school operations access required");
    }
    // In-progress items (pending/extracting/matching) get a separate "processing"
    // bucket so the UI can show a spinner immediately on upload — otherwise a
    // freshly-dropped scan vanishes for the ~10s until the AI pipeline finishes,
    // which reads as a bug.
    //
    // Filter: only show items younger than STALE_MS. A crashed action can leave
    // a row stuck in pending/extracting forever; if we showed those, the spinner
    // section would grow unbounded and never clear. Stale rows still exist in
    // the DB — a cron sweep should move them to `error`, but until then we just
    // don't render them in the live feed.
    const STALE_MS = 10 * 60 * 1000; // 10 min — far longer than any real run
    const cutoff = Date.now() - STALE_MS;
    const inProgressStatuses = ["pending", "extracting", "matching"] as const;
    const inProgressRows = (
      await filterScannerScope(
        ctx,
        (
          await Promise.all(
            inProgressStatuses.map((s) =>
              takeByProcessingStatus(ctx, scope.lens, s, 100),
            ),
          )
        ).flat(),
        scope,
      )
    )
      .filter((r) => r._creationTime >= cutoff)
      .sort((a, b) => b._creationTime - a._creationTime);
    const processing = inProgressRows.map((r) => ({
      _id: r._id,
      _creationTime: r._creationTime,
      title: r.title,
      source: r.source,
      processingStatus: r.processingStatus,
      fileMimeType: r.fileMimeType,
    }));

    // Bound every index read before enrichment. Review candidates are selected
    // separately so older unresolved scans do not disappear behind newer filed
    // work as portfolio history grows. Only a missing scholar puts a scan in
    // review (`needsReview`), so the candidates are the scans with no settled
    // scholar match; an open assignment alone doesn't.
    const REVIEW_CANDIDATE_LIMIT = 100;
    const PROCESSED_CANDIDATE_LIMIT = 150;
    const reviewCandidateGroups = await Promise.all([
      takeByProcessingMatch(
        ctx,
        scope.lens,
        "unmatched",
        REVIEW_CANDIDATE_LIMIT,
      ),
      takeByProcessingMatch(
        ctx,
        scope.lens,
        "ambiguous",
        REVIEW_CANDIDATE_LIMIT,
      ),
    ]);
    const latestReady = await takeByProcessingStatus(
      ctx,
      scope.lens,
      "ready",
      PROCESSED_CANDIDATE_LIMIT,
    );
    const candidates = new Map(
      (
        await filterScannerScope(
          ctx,
          [...reviewCandidateGroups.flat(), ...latestReady],
          scope,
        )
      ).map((row) => [row._id, row]),
    );
    const readyRows = [...candidates.values()].sort(
      (a, b) => b._creationTime - a._creationTime,
    );
    const rows = [
      ...readyRows.filter(needsReview).slice(0, REVIEW_CANDIDATE_LIMIT),
      ...readyRows.filter((row) => !needsReview(row)).slice(0, 100),
    ];

    // Resolve scholar names + assignment titles in batch.
    const attributionIdsByItem = new Map(
      await Promise.all(
        rows.map(async (row) => [
          row._id,
          await attributedScholarIds(ctx, row),
        ] as const),
      ),
    );
    const scholarIds = new Set(
      [...attributionIdsByItem.values()].flat().map(String),
    );
    const assignmentIds = new Set(rows.map((r) => r.assignmentId).filter(Boolean));
    const scholarName = new Map<string, string>();
    for (const id of scholarIds) {
      const u = await ctx.db.get(id as Doc<"users">["_id"]);
      if (u) scholarName.set(id, u.name ?? u.username ?? "Scholar");
    }
    const assignmentTitle = new Map<string, string>();
    for (const id of assignmentIds) {
      const a = await ctx.db.get(id as Doc<"assignments">["_id"]);
      if (a) {
        // A standing (unitId-less) assignment has no unit to fall back to.
        const unit = a.unitId ? await ctx.db.get(a.unitId) : null;
        assignmentTitle.set(id as string, a.title ?? unit?.title ?? "Assignment");
      }
    }
    const activityIds = new Set(rows.map((r) => r.activityId).filter(Boolean));
    const activityTitle = new Map<string, string>();
    for (const id of activityIds) {
      const a = await ctx.db.get(id as Doc<"activities">["_id"]);
      if (a) activityTitle.set(id as string, a.title);
    }

    const toReview = [];
    const processed = [];
    // A scan that has EVER been filed is a scholar's work: operations staff
    // still see the row (title, scholar, date, label, filing) so they can
    // refile it, but no image or AI caption of it — in either bucket, so an
    // unfiled scan back in To review stays imageless. Withheld server-side,
    // never by the client.
    const teachingReadMemo = new Map<Id<"users">, boolean>();
    for (const r of rows) {
      const withholdImage = !(await canReadItemContent(
        ctx,
        r,
        teachingReadMemo,
      ));
      const attributionIds = attributionIdsByItem.get(r._id) ?? [];
      const attributionNames = attributionIds.map(
        (id) => scholarName.get(String(id)) ?? "Scholar",
      );
      const familySharing = await portfolioFamilySharingEligibility(
        ctx,
        attributionIds,
        portfolioItemContainsIdentifiableMedia(r),
      );
      const capture = await captureForPortfolioItem(ctx, r);
      // A Decibel meter take: its poster is the item's thumbnail, and its
      // length lives on the take row.
      const meterTake =
        r.source === "decibel_meter"
          ? await ctx.db
              .query("decibelMeterTakes")
              .withIndex("by_portfolio_item", (q) => q.eq("portfolioItemId", r._id))
              .unique()
          : null;
      const enriched = enrich(
        r,
        attributionNames[0] ?? null,
        r.assignmentId ? (assignmentTitle.get(r.assignmentId as string) ?? null) : null,
        r.activityId ? (activityTitle.get(r.activityId as string) ?? null) : null,
      );
      const item = {
        ...enriched,
        ...(withholdImage
          ? { aiCaption: undefined, thumbStatus: undefined }
          : {}),
        scholarIds: attributionIds,
        scholarNames: attributionNames,
        familyVisibility: r.familyVisibility ?? "attributed_families",
        canShareWithFamilies: familySharing.allowed,
        familySharingBlocker: familySharing.blocker,
        thumbUrl:
          !withholdImage && r.thumbStorageId
            ? await ctx.storage.getUrl(r.thumbStorageId)
            : null,
        videoThumbUrl:
          !withholdImage && capture?.videoThumbStorageId
            ? await ctx.storage.getUrl(capture.videoThumbStorageId)
            : !withholdImage && meterTake && r.thumbStorageId
              ? await ctx.storage.getUrl(r.thumbStorageId)
              : null,
        videoDurationMs: capture?.videoDurationMs ?? meterTake?.durationMs ?? null,
        // Retagging a capture offers the STATION'S group roster, not the whole
        // school: a program cohort is mostly program guests, who are filtered
        // out of the ordinary scholar picker.
        captureRosterIds: capture
          ? await captureStationRosterIds(ctx, capture)
          : undefined,
      };
      if (needsReview(r)) toReview.push(item);
      else processed.push(item);
    }
    const failed = await failedScansInScope(ctx, scope);
    return { failed, processing, toReview, processed };
  },
});

/**
 * Counts for the header control: items needing review (badge: no scholar
 * yet, per `needsReview`) + items still processing (spinner). One always-on
 * query so the header reflects in-flight work even while the drawer is closed
 * (scannerFeed is skipped when closed).
 */
export const scannerCounts = authedQuery({
  args: {
    scope: v.optional(v.string()),
    programGroupId: v.optional(v.id("scholarGroups")),
  },
  handler: async (ctx, args) => {
    const scope = await resolveScannerScope(ctx, args);
    const { reviewableGroups } = scope;
    if (!scope.ordinaryLens && scope.reviewableGroups.length === 0) {
      return { toReview: 0, processing: 0, failed: 0, reviewableGroups };
    }
    // The same candidates as scannerFeed's To review: scans with no settled
    // scholar. A scholar with no assignment is not waiting on anyone.
    const reviewGroups = await Promise.all([
      takeByProcessingMatch(ctx, scope.lens, "unmatched", 100),
      takeByProcessingMatch(ctx, scope.lens, "ambiguous", 100),
    ]);
    const reviewCandidates = await filterScannerScope(
      ctx,
      reviewGroups.flat(),
      scope,
    );
    const reviewRows = new Map(
      reviewCandidates
        .filter(needsReview)
        .map((row) => [row._id, row]),
    );
    const toReview = reviewRows.size;

    // Mirror scannerFeed's "processing" bucket: in-flight statuses, younger
    // than STALE_MS (a crashed action can strand a row in pending forever, and
    // we don't want the header spinner stuck on).
    const STALE_MS = 10 * 60 * 1000;
    const cutoff = Date.now() - STALE_MS;
    const inProgressStatuses = ["pending", "extracting", "matching"] as const;
    const processingCandidates = (
      await Promise.all(
        inProgressStatuses.map((s) =>
          takeByProcessingStatus(ctx, scope.lens, s, 100),
        ),
      )
    ).flat();
    const processingRows = (
      await filterScannerScope(ctx, processingCandidates, scope)
    ).filter(
      (row) =>
        row._creationTime >= cutoff,
    );

    // A scan that couldn't be read needs a person as much as one waiting for
    // review does, so the header badge counts both (the drawer may be closed).
    const failed = (await failedScansInScope(ctx, scope)).length;

    return {
      toReview,
      processing: processingRows.length,
      failed,
      reviewableGroups,
    };
  },
});

/** Active (non-archived) assignments a teacher can tag items into. */
export const listAssignmentsForPicker = authedQuery({
  args: {},
  handler: async (ctx) => {
    requireScholarAdmin(ctx);
    const rows = await ctx.db.query("assignments").collect();
    const active = [];
    for (const assignment of rows) {
      if (
        assignment.archivedAt == null &&
        (await canManageAssignment(ctx, assignment))
      ) {
        active.push(assignment);
      }
    }
    const out = [];
    for (const a of active) {
      // A standing (unitId-less) assignment has no unit title fallback.
      const unit = a.unitId ? await ctx.db.get(a.unitId) : null;
      out.push({
        id: a._id,
        title: a.title ?? unit?.title ?? "Assignment",
        createdAt: a._creationTime,
      });
    }
    return out;
  },
});

/**
 * Activities a scanned item can be filed to within a given assignment — the
 * assignment's unit walked lessons → activities, newest lesson order first.
 * Excludes Share Back activities (you don't scan INTO a digest). Each row
 * notes its kind + lesson so the picker can group them.
 */
export const listActivitiesForAssignment = authedQuery({
  args: { assignmentId: v.id("assignments") },
  handler: async (ctx, args) => {
    requireScholarAdmin(ctx);
    const assignment = await ctx.db.get(args.assignmentId);
    if (!assignment) return [];
    if (!(await canManageAssignment(ctx, assignment))) {
      throw new Error("Forbidden: school operations access required");
    }
    // A standing (unitId-less) assignment has no unit/lessons to file into.
    if (!assignment.unitId) return [];
    const lessons = await ctx.db
      .query("lessons")
      .withIndex("by_unit", (q) => q.eq("unitId", assignment.unitId!))
      .collect();
    lessons.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const out: Array<{
      id: Id<"activities">;
      title: string;
      kind: "online" | "offline";
      lessonTitle: string;
      order: number;
    }> = [];
    for (const lesson of lessons) {
      const acts = await ctx.db
        .query("activities")
        .withIndex("by_lesson", (q) => q.eq("lessonId", lesson._id))
        .collect();
      acts.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      for (const a of acts) {
        // No scans attach to Share Backs or external-site (web) work, nor to
        // adaptive problem sets, games, simulators or apps (no scanned
        // artifact — a game's record is its evidence digest, a simulator's is
        // its run log). Effective kind, so an app stored as online is skipped.
        const kind = effectiveActivityKind(a);
        if (
          kind === "shareBack" ||
          kind === "web" ||
          kind === "problem_set" ||
          kind === "game" ||
          kind === "simulator" ||
          kind === "vibecode"
        )
          continue;
        out.push({
          id: a._id,
          title: a.title,
          kind,
          lessonTitle: lesson.title,
          order: a.order ?? 0,
        });
      }
    }
    return out;
  },
});

/**
 * Read-only view of an OFFLINE project: its scanned deliverables, each with a
 * thumbnail + file URL + caption + grading. Backs the read-only drill-in when
 * a teacher opens an offline project (it has no chat to render). Visible to
 * teaching staff and to the owning scholar (their own work) — not to
 * operations staff.
 */
export const offlineSessionView = authedQuery({
  args: { sessionId: v.id("sessions") },
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.isOffline !== true) return null;
    const isOwner = session.userId === ctx.user._id;
    // Scores, rubric results and teacher feedback are the learning record:
    // teaching staff only, never operations staff (who file the scans).
    const canReadScholarWork =
      !isOwner &&
      !!session.userId &&
      (await canUserReadScholarWork(ctx, ctx.user, session.userId));
    if (!isOwner && !canReadScholarWork) {
      throw new Error("Forbidden");
    }
    // The teacher grade control + AI-assess are teacher-only mutations; only a
    // staff viewer should see them. The owning scholar gets a read-only,
    // portrait-not-report-card view (Phase 2 — deliverable-kinds §6).
    const viewerCanGrade = !isOwner && isScholarAdminRole(ctx.user.role);
    const deliverables = await ctx.db
      .query("deliverables")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();
    const items = (
      await Promise.all(
        deliverables.map(async (d) => {
          const item = d.portfolioItemId
            ? await ctx.db.get(d.portfolioItemId)
            : null;
          // A capture station item is not a general offline deliverable. Without
          // this check, this route could mint a signed URL after the staff-facing
          // capture boundary denied it. Owning scholars retain the explicit
          // portfolio self-read route; staff need the current capture-review
          // capability for this group.
          if (item?.source === "capture_station") {
            try {
              await requirePortfolioItemAccess(ctx, item);
            } catch {
              return null;
            }
          }
          return {
            deliverableId: d._id,
            title: item?.title ?? "Scanned work",
            caption: item?.aiCaption ?? null,
            thumbUrl: item?.thumbStorageId
              ? await ctx.storage.getUrl(item.thumbStorageId)
              : null,
            fileUrl: item?.fileStorageId
              ? await ctx.storage.getUrl(item.fileStorageId)
              : null,
            overall: d.overall ?? null,
            rubricPassed: d.rubricPassed ?? null,
            // Scholar-facing "Checked by your teacher" state (Phase 2). A stamp
            // exists once a teacher grade or an assess has run; feedback is the
            // teacher's written note, shown only when present.
            checkedAt: d.rubricCheckedAt ?? null,
            checkedBy: d.rubricCheckedBy ?? null,
            teacherFeedback:
              d.rubricFeedback && d.rubricFeedback.trim().length > 0
                ? d.rubricFeedback
                : null,
            submittedAt: d.submittedAt,
          };
        }),
      )
    ).filter((item): item is NonNullable<typeof item> => item !== null);
    items.sort((a, b) => b.submittedAt - a.submittedAt);

    const activity = session.activityId
      ? await ctx.db.get(session.activityId)
      : null;
    const lesson = session.lessonId ? await ctx.db.get(session.lessonId) : null;
    const unit = session.unitId ? await ctx.db.get(session.unitId) : null;
    const assignment = session.assignmentId
      ? await ctx.db.get(session.assignmentId)
      : null;
    const teacher = assignment ? await ctx.db.get(assignment.teacherId) : null;
    const scheduleEntry = (
      assignment ? await readSchedule(ctx, assignment) : []
    ).find(
      (entry) =>
        String(entry.activityId) === String(session.activityId) &&
        entryTargetsScholar(entry, session.userId),
    );
    const resources = activity
      ? await activityResourceDisplayRows(ctx, activity._id)
      : [];
    // The finish block (TRA-458): the owning scholar can say "I did it" for
    // live offline homework with no completion yet, and undo their OWN mark
    // while the homework is live. Staff never see it — teachers mark from the
    // Run page, and a staff account can't say a scholar did the work.
    const completion =
      session.assignmentId && session.activityId
        ? await ctx.db
            .query("activityCompletions")
            .withIndex("by_scholar_assignment", (q) =>
              q
                .eq("scholarId", session.userId)
                .eq("assignmentId", session.assignmentId!),
            )
            .filter((q) => q.eq(q.field("activityId"), session.activityId!))
            .first()
        : null;
    // Liveness here only gates OFFERING the button (T11: it can go stale while
    // the page is open); the mutation re-checks and refuses an ended entry
    // legibly, so a stale "I did it" never writes.
    const homework =
      isOwner && session.assignmentId && session.activityId
        ? await resolveScholarHomework(
            ctx,
            session.userId,
            session.assignmentId,
            session.activityId,
          )
        : null;
    const homeworkLive = homework?.ok === true;
    const selfMark =
      isOwner && completion && isScholarHomeworkMark(completion)
        ? {
            completionId: completion._id,
            completedAt: completion.completedAt,
            canUndo: homeworkLive,
          }
        : null;
    const canMarkDone = homeworkLive && !completion;

    return {
      title: session.title,
      // Scholar-visible (owning scholar reads their own offline work), so the
      // payload `description` carries the scholar-facing copy — never the
      // teacher-facing `activity.description`.
      description:
        activity?.scholarDescription && activity.scholarDescription.trim().length > 0
          ? activity.scholarDescription
          : null,
      unitTitle: unit?.title ?? null,
      unitEmoji: unit?.emoji ?? null,
      lessonTitle: lesson?.title ?? null,
      teacherName: teacher?.name ?? null,
      dueAt: scheduleEntry?.dueAt ?? null,
      isHomework: scheduleEntry?.mode === "homework",
      timeZone: await timeZoneForScholar(ctx, session.userId),
      resources,
      items,
      viewerCanGrade,
      assignmentId: session.assignmentId ?? null,
      activityId: session.activityId ?? null,
      canMarkDone,
      selfMark,
    };
  },
});

// ── Internal API (consumed by portfolioActions + driveSync) ─────────────

/** Internal: fetch a row including text/storage fields. */
export const aiGetItem = internalQuery({
  args: { itemId: v.id("portfolioItems") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.itemId);
  },
});

/**
 * Internal: the set of Drive file ids already ingested. The sync action uses
 * this to skip downloading files it's seen, so a poll over a folder of N
 * scans only fetches the new ones.
 */
export const knownDriveFileIds = internalQuery({
  args: {},
  handler: async (ctx) => {
    // "Known" = don't auto-ingest: files that still have items, plus files
    // whose items a teacher deleted (dismissals) — otherwise the folder sync
    // resurrects deleted scans.
    const rows = await ctx.db.query("portfolioItems").collect();
    const dismissals = await ctx.db.query("driveFileDismissals").collect();
    return [
      ...rows
        .map((r) => r.driveFileId)
        .filter((id): id is string => id != null),
      ...dismissals.map((d) => d.driveFileId),
    ];
  },
});

/** Internal: roster of scholars for the matcher (id + name + username).
 *
 * When `institutionId` is given, the roster is CONSTRAINED to that
 * institution's scholars (plus unassigned scholars when it's the primary
 * school — mirrors `scholarInLens`). This is the cross-tenant correctness fix:
 * a page scanned at School A can never match School B's roster. With no
 * institutionId (legacy / unscoped callers) the full roster is returned. */
export const listScholarsForMatch = internalQuery({
  args: { institutionId: v.optional(v.id("institutions")) },
  handler: async (ctx, args) => {
    const scholars = await ctx.db
      .query("users")
      .withIndex("by_role", (q) => q.eq("role", ROLES.SCHOLAR))
      .collect();
    let roster = scholars;
    if (args.institutionId) {
      const inst = await ctx.db.get(args.institutionId);
      const isPrimary = !!inst?.isPrimary;
      roster = scholars.filter(
        (s) =>
          s.institutionId === args.institutionId ||
          (s.institutionId === undefined && isPrimary),
      );
    }
    return roster.map((s) => ({
      id: s._id as string,
      name: s.name ?? null,
      username: s.username ?? null,
    }));
  },
});

/** Internal: patch processingStatus (+ optional error). */
export const aiPatchProcessingStatus = internalMutation({
  args: {
    itemId: v.id("portfolioItems"),
    status: v.union(
      v.literal("pending"),
      v.literal("extracting"),
      v.literal("matching"),
      v.literal("ready"),
      v.literal("error"),
    ),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.itemId, {
      processingStatus: args.status,
      processingError: args.error,
    });
    // Processing just finished. This is the ONE moment the ingest pipeline
    // (portfolioActions.extractAndMatch) hands an item off with a resolved
    // scholar and no teacher touch, so it's where an activity-LESS scan gets
    // its observer pass scheduled (reconcile's non-materializing branch →
    // portfolioAssess). Only on "ready": reconciling a still-processing or
    // errored item would materialize/tear down deliverables mid-flight.
    if (args.status === "ready") {
      await stampFiledIfProcessed(ctx, args.itemId);
      await reconcilePortfolioMaterialization(ctx, args.itemId);
    }
  },
});

/** Internal: set the thumbnail status (+ optional storage id). */
export const aiSetThumb = internalMutation({
  args: {
    itemId: v.id("portfolioItems"),
    thumbStorageId: v.optional(v.id("_storage")),
    status: v.union(
      v.literal("pending"),
      v.literal("ready"),
      v.literal("error"),
    ),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) {
      if (args.thumbStorageId) {
        await ctx.storage.delete(args.thumbStorageId);
      }
      return false;
    }
    const patch: Partial<Doc<"portfolioItems">> = { thumbStatus: args.status };
    if (args.thumbStorageId !== undefined) patch.thumbStorageId = args.thumbStorageId;
    await ctx.db.patch(args.itemId, patch);
    return true;
  },
});

/**
 * Internal: atomically swap in a page-rotation repair and invalidate every
 * derived rendering. The action stores the replacement first; if the item was
 * deleted meanwhile, this mutation cleans that orphaned blob.
 */
export const replaceFileAfterRotation = internalMutation({
  args: {
    itemId: v.id("portfolioItems"),
    expectedOldStorageId: v.id("_storage"),
    newStorageId: v.id("_storage"),
    newSizeBytes: v.number(),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) {
      await ctx.storage.delete(args.newStorageId);
      return { replaced: false };
    }
    if (item.fileStorageId !== args.expectedOldStorageId) {
      await ctx.storage.delete(args.newStorageId);
      return { replaced: false };
    }
    if (item.fileMimeType !== "application/pdf" || !item.fileStorageId) {
      await ctx.storage.delete(args.newStorageId);
      throw new Error("Only stored PDF portfolio items can be rotation-repaired");
    }

    const borrowedOriginal = await ctx.db
      .query("parentMessageAttachments")
      .withIndex("by_storage", (q) => q.eq("storageId", item.fileStorageId!))
      .first();
    const staleDerivedIds = [
      item.thumbStorageId,
      item.magicStorageId,
      item.magicThumbStorageId,
    ].filter((id): id is Id<"_storage"> => id != null);

    await ctx.db.patch(args.itemId, {
      fileStorageId: args.newStorageId,
      fileSizeBytes: args.newSizeBytes,
      thumbStorageId: undefined,
      thumbStatus: "pending",
      magicStorageId: undefined,
      magicThumbStorageId: undefined,
      magicInstruction: undefined,
    });

    if (!borrowedOriginal) {
      await ctx.storage.delete(item.fileStorageId);
    }
    for (const storageId of staleDerivedIds) {
      await ctx.storage.delete(storageId);
    }
    return { replaced: true };
  },
});

/**
 * Internal: ids of items that have a file but no thumbnail yet (and aren't
 * already queued). Drives the backfill in portfolioThumbs.backfill. Items stuck
 * in "pending" past THUMB_PENDING_STALE_MS ARE included so a hung/killed
 * generate action can be re-driven (a fresh, still-generating item is left
 * alone to avoid racing its in-flight generate).
 */
export const itemsMissingThumb = internalQuery({
  args: { limit: v.number() },
  handler: async (ctx, args) => {
    const rows = await ctx.db.query("portfolioItems").collect();
    return rows
      .filter(
        (r) =>
          r.fileStorageId != null &&
          r.thumbStorageId == null &&
          (r.thumbStatus !== "pending" ||
            Date.now() - r._creationTime > THUMB_PENDING_STALE_MS),
      )
      .slice(0, args.limit)
      .map((r) => r._id);
  },
});

/** The date the intake read found written on a page (lib/scanWorkDate.ts). */
const writtenDateValidator = v.object({
  year: v.union(v.number(), v.null()),
  month: v.number(),
  day: v.number(),
});

/** Internal: write the vision-extraction outputs. */
export const aiPatchExtraction = internalMutation({
  args: {
    itemId: v.id("portfolioItems"),
    caption: v.optional(v.string()),
    extractedText: v.optional(v.string()),
    detectedName: v.optional(v.string()),
    documentHeading: v.optional(v.string()),
    // Optionally upgrade the title from the AI caption when the Drive
    // filename was junk ("scan_0042.pdf").
    title: v.optional(v.string()),
    writtenDate: v.optional(writtenDateValidator),
  },
  handler: async (ctx, args) => {
    const patch: Partial<Doc<"portfolioItems">> = {};
    if (args.caption !== undefined) patch.aiCaption = args.caption;
    if (args.extractedText !== undefined) patch.extractedText = args.extractedText;
    if (args.detectedName !== undefined) patch.detectedName = args.detectedName;
    if (args.documentHeading !== undefined) {
      patch.documentHeading = normalizeDocumentHeading(args.documentHeading);
    }
    if (args.title !== undefined) patch.title = args.title;
    await ctx.db.patch(args.itemId, patch);

    // The date written on the page, unless the scan already has one: staff
    // may have set it while this read was running.
    const item = args.writtenDate ? await ctx.db.get(args.itemId) : null;
    if (args.writtenDate && item && item.workDate === undefined) {
      const workDate = resolveWorkDate(
        args.writtenDate,
        item._creationTime,
        await scanTimeZone(ctx, item),
      );
      if (workDate !== undefined) await applyWorkDate(ctx, item, workDate);
    }

    // OCR/caption just landed — if this item already materialized a
    // deliverable for a baseline/exit-ticket activity, (re)assess it now
    // that there's text. Covers the tag-then-OCR ordering (reconcile fired
    // at tag time before any text existed).
    if (args.extractedText !== undefined || args.caption !== undefined) {
      const deliverables = await ctx.db
        .query("deliverables")
        .withIndex("by_portfolioItem", (q) =>
          q.eq("portfolioItemId", args.itemId),
        )
        .collect();
      for (const deliverable of deliverables) {
        await maybeScheduleArtifactAssessment(ctx, deliverable._id);
      }
    }
  },
});

/** Internal: write only the printed document heading (used by the backfill). */
export const aiPatchDocumentHeading = internalMutation({
  args: {
    itemId: v.id("portfolioItems"),
    documentHeading: v.string(),
  },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.itemId, {
      documentHeading: normalizeDocumentHeading(args.documentHeading),
    });
  },
});

/** Internal: the school's subjects a scan's subject is picked from (its class
 *  names, `schoolSubjectOptions`). `at` comes from the calling action. */
export const subjectOptionsForIntake = internalQuery({
  args: {
    institutionId: v.optional(v.id("institutions")),
    at: v.number(),
  },
  returns: v.array(v.string()),
  handler: async (ctx, args) =>
    await schoolSubjectOptions(ctx, args.institutionId, args.at),
});

/** Internal: one page of scans read before intake picked a subject, for
 *  `portfolioActions.backfillScanSubjects`, each with its school's class
 *  names. Paged so a run never reads the whole table in one query.
 *  - Only scans with no assignment: work filed to one takes its family tile
 *    from the unit's subject, so a read there changes nothing a family sees.
 *  - Only files intake itself can read (`isIngestibleMime`): anything else (a
 *    recording, a video, a Drive doc) would cost a model call that fails.
 *  - A scan whose school is unknown or has no classes yet is counted, not
 *    returned: there is nothing to pick from, and it stays unread so a run
 *    after the timetable is set up still reaches it. */
export const subjectBackfillCandidates = internalQuery({
  args: {
    at: v.number(),
    cursor: v.union(v.string(), v.null()),
    numItems: v.number(),
  },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("portfolioItems")
      .withIndex("by_processingStatus", (q) =>
        q.eq("processingStatus", "ready"),
      )
      .paginate({ cursor: args.cursor, numItems: args.numItems });
    const subjectsBySchool = new Map<Id<"institutions">, string[]>();
    const candidates = [];
    let noSubjects = 0;
    for (const item of page.page) {
      if (item.subject !== undefined || item.fileStorageId == null) continue;
      if (item.assignmentId !== undefined) continue;
      if (!isIngestibleMime(item.fileMimeType ?? "application/pdf")) continue;
      const institutionId = await scanInstitutionId(ctx, item);
      let subjects = institutionId ? subjectsBySchool.get(institutionId) : [];
      if (subjects === undefined && institutionId) {
        subjects = await schoolSubjectOptions(ctx, institutionId, args.at);
        subjectsBySchool.set(institutionId, subjects);
      }
      if (!institutionId || !subjects?.length) {
        noSubjects += 1;
        continue;
      }
      candidates.push({
        _id: item._id,
        title: item.title,
        institutionId,
        fileStorageId: item.fileStorageId,
        fileMimeType: item.fileMimeType ?? null,
        subjects,
      });
    }
    return {
      candidates,
      noSubjects,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});

/** Internal: write a scan's subject from a read of the page. Never over a
 *  subject staff set while the read was running. */
export const aiPatchSubject = internalMutation({
  args: { itemId: v.id("portfolioItems"), subject: v.string() },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item || item.subject !== undefined) return;
    await ctx.db.patch(args.itemId, { subject: args.subject.trim() });
  },
});

/**
 * Backfill ready scans whose ingest predated printed-heading extraction.
 * By default, the "" result sentinel remains terminal. Operators can retry
 * empty results or every eligible scan after extraction improvements.
 */
export const sweepMissingHeadings = internalMutation({
  args: {
    limit: v.optional(v.number()),
    redoEmpty: v.optional(v.boolean()),
    redoAll: v.optional(v.boolean()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{ considered: number; scheduled: number }> => {
    const limit = Math.max(1, args.limit ?? 50);
    const force = (args.redoEmpty ?? false) || (args.redoAll ?? false);
    const candidates = await ctx.db
      .query("portfolioItems")
      .withIndex("by_processingStatus", (q) =>
        q.eq("processingStatus", "ready"),
      )
      .collect();

    let scheduled = 0;
    for (const item of candidates) {
      if (scheduled >= limit) break;
      if (
        !args.redoAll &&
        item.documentHeading !== undefined &&
        !(args.redoEmpty && item.documentHeading === "")
      ) {
        continue;
      }
      if (item.fileStorageId == null) continue;
      await ctx.scheduler.runAfter(
        0,
        internal.portfolioActions.extractHeadingOnly,
        { itemId: item._id, force },
      );
      scheduled++;
    }
    return { considered: candidates.length, scheduled };
  },
});

/**
 * Internal: write the match verdict. For Drive-sourced items only — manual
 * uploads are already "confirmed" and we never overwrite a teacher's choice.
 */
export const aiSetMatch = internalMutation({
  args: {
    itemId: v.id("portfolioItems"),
    scholarId: v.optional(v.id("users")),
    matchStatus: v.union(
      v.literal("unmatched"),
      v.literal("ambiguous"),
      v.literal("matched"),
      v.literal("confirmed"),
    ),
    matchConfidence: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) return;
    if (item.matchStatus === "confirmed") return; // never clobber a human/manual decision
    // A re-match (e.g. after a rotation re-extract) can un-resolve an
    // AI-filed scan; record that it was filed first (see hasBeenFiled).
    await stampFiledIfProcessed(ctx, args.itemId);
    await ctx.db.patch(args.itemId, {
      scholarId: args.scholarId,
      matchStatus: args.matchStatus,
      matchConfidence: args.matchConfidence,
    });
    // Keep the canonical attribution table in step with the legacy field, so
    // these rows survive the eventual legacy-scholarId narrow. Any existing
    // rows here are AI-written too (a teacher touch sets "confirmed", which
    // bailed above), so reconciling them away on a re-match is safe.
    const existing = await ctx.db
      .query("portfolioAttributions")
      .withIndex("by_item", (q) => q.eq("portfolioItemId", args.itemId))
      .collect();
    const keep = args.scholarId ?? null;
    for (const row of existing) {
      if (row.scholarId !== keep) await ctx.db.delete(row._id);
    }
    if (keep && !existing.some((row) => row.scholarId === keep)) {
      await ctx.db.insert("portfolioAttributions", {
        portfolioItemId: args.itemId,
        scholarId: keep,
        attributedAt: Date.now(),
      });
    }
  },
});

/**
 * Internal: has this Drive file already been ingested? Dedupe gate so a
 * re-delivered webhook (or a safety-net poll overlapping a push) never
 * double-ingests. A file can split into several items, so we check existence
 * rather than uniqueness.
 */
export const hasItemsForDriveFile = internalQuery({
  args: { driveFileId: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("portfolioItems")
      .withIndex("by_driveFileId", (q) => q.eq("driveFileId", args.driveFileId))
      .first();
    return existing !== null;
  },
});

/**
 * Internal: should an AUTOMATIC ingest path (watch re-delivery) skip this
 * Drive file? True when items still exist for it OR a teacher deleted its
 * items (a dismissal). The explicit re-pick (`ingestDriveFileById`) keeps
 * using `hasItemsForDriveFile` so a deliberate re-import beats a dismissal.
 */
export const driveFileAlreadyHandled = internalQuery({
  args: { driveFileId: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("portfolioItems")
      .withIndex("by_driveFileId", (q) => q.eq("driveFileId", args.driveFileId))
      .first();
    if (existing !== null) return true;
    const dismissed = await ctx.db
      .query("driveFileDismissals")
      .withIndex("by_driveFileId", (q) => q.eq("driveFileId", args.driveFileId))
      .first();
    return dismissed !== null;
  },
});

/**
 * Internal: create one finished portfolio item (a segment of a scan, or a
 * whole single-page scan). Called by the ingestion action AFTER it has
 * extracted + matched, so the row lands "ready" with its scholar verdict.
 * One Drive file may produce several of these (a stack of submissions).
 */
export const insertSegment = internalMutation({
  args: {
    source: v.union(
      v.literal("google_drive"),
      v.literal("upload"),
      v.literal("photo"),
    ),
    driveFileId: v.optional(v.string()),
    title: v.string(),
    fileStorageId: v.id("_storage"),
    fileMimeType: v.optional(v.string()),
    fileSizeBytes: v.optional(v.number()),
    pageRange: v.optional(v.object({ start: v.number(), end: v.number() })),
    detectedName: v.optional(v.string()),
    documentHeading: v.optional(v.string()),
    aiCaption: v.optional(v.string()),
    extractedText: v.optional(v.string()),
    scholarId: v.optional(v.id("users")),
    matchStatus: v.union(
      v.literal("unmatched"),
      v.literal("ambiguous"),
      v.literal("matched"),
    ),
    matchConfidence: v.optional(v.number()),
    assignmentId: v.optional(v.id("assignments")),
    assignmentStatus: v.union(
      v.literal("unresolved"),
      v.literal("matched"),
      v.literal("none"),
    ),
    // One of the school's class names, or "" when the read found none fits
    // (lib/scanSubject.ts). Absent when the school has no classes.
    subject: v.optional(v.string()),
    institutionId: v.optional(v.id("institutions")),
    writtenDate: v.optional(writtenDateValidator),
  },
  handler: async (ctx, args) => {
    if (args.driveFileId) {
      const existing = (
        await ctx.db
          .query("portfolioItems")
          .withIndex("by_driveFileId", (q) =>
            q.eq("driveFileId", args.driveFileId!),
          )
          .collect()
      ).find((item) =>
        // Upsert onto segments an earlier attempt wrote, never onto this
        // run's own placeholder: a Drive-picked image has no page range
        // either, so matching it returned the placeholder, which the run
        // then deleted, and the image was never filed.
        item.processingStatus !== "ready"
          ? false
          : item.pageRange == null && args.pageRange == null
            ? true
            : item.pageRange != null &&
              args.pageRange != null &&
              item.pageRange.start === args.pageRange.start &&
              item.pageRange.end === args.pageRange.end,
      );
      if (existing) {
        if (existing.fileStorageId !== args.fileStorageId) {
          await ctx.storage.delete(args.fileStorageId);
        }
        return existing._id;
      }
    }
    const itemId = await ctx.db.insert("portfolioItems", {
      title: args.title.trim() || "Untitled scan",
      source: args.source,
      driveFileId: args.driveFileId,
      fileStorageId: args.fileStorageId,
      fileMimeType: args.fileMimeType,
      fileSizeBytes: args.fileSizeBytes,
      pageRange: args.pageRange,
      detectedName: args.detectedName,
      documentHeading:
        args.documentHeading === undefined
          ? undefined
          : normalizeDocumentHeading(args.documentHeading),
      aiCaption: args.aiCaption,
      extractedText: args.extractedText,
      scholarId: args.scholarId,
      matchStatus: args.matchStatus,
      matchConfidence: args.matchConfidence,
      assignmentId: args.assignmentId,
      assignmentStatus: args.assignmentStatus,
      subject: args.subject,
      institutionId: args.institutionId,
      workDate: args.writtenDate
        ? resolveWorkDate(
            args.writtenDate,
            Date.now(),
            await timeZoneForInstitution(ctx, args.institutionId),
          )
        : undefined,
      processingStatus: "ready",
      thumbStatus: "pending",
      // Only an AI match to an assignment the scholar is on shares on
      // arrival. A scan filed as "none" because no assignment is active
      // anywhere waits staff-only for a teacher, who can share or refile it.
      familyVisibility:
        args.assignmentId && args.assignmentStatus === "matched"
          ? "attributed_families"
          : "staff_only",
    });
    if (args.scholarId) {
      await ctx.db.insert("portfolioAttributions", {
        portfolioItemId: itemId,
        scholarId: args.scholarId,
        attributedAt: Date.now(),
      });
    }
    // The segment file is final here (rotated copies already stored), so the
    // thumbnail can render off it immediately.
    await ctx.scheduler.runAfter(0, internal.portfolioThumbs.generate, { itemId });

    // Capstone: auto-file by the live activity window. When the scholar is
    // matched and the assignment is known, the activity the cohort was doing
    // at scan time is inferable — `liveActivityAt` returns the activity whose
    // LIVE window contained the timestamp. If it resolves, tag it and
    // materialize, so a printed worksheet flows straight to a graded-pending
    // submission with no teacher touch. If no window matches (e.g. the scan
    // arrived after a class-focus push auto-cleared), the activity stays open
    // for the teacher — the same conservative stance as assignment matching.
    //
    // Uses ingest time as the capture-time proxy. For the printer→Drive path
    // that's within seconds of the scan; a future refinement could thread the
    // Drive file's capture/modified time for work scanned well after class.
    if (args.matchStatus === "matched" && args.scholarId && args.assignmentId) {
      const activityId = await liveActivityAt(
        ctx,
        args.assignmentId,
        args.scholarId,
        Date.now(),
      );
      if (activityId) {
        await ctx.db.patch(itemId, { activityId });
      }
    }
    // Always reconcile: with an activity this materializes the offline session
    // + deliverable (as before); WITHOUT one it schedules the scan observer for
    // an item that would otherwise produce nothing downstream (portfolioAssess).
    // The row lands "ready" here, so this is the segment path's hand-off point.
    await reconcilePortfolioMaterialization(ctx, itemId);
    return itemId;
  },
});

/**
 * Internal: active assignments for the AI classifier — id, title, unit title +
 * topic, and the enrolled scholar ids (so the classifier can cross-check that a
 * guessed assignment actually includes the matched scholar).
 */
export const activeAssignmentsForMatch = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("assignments").collect();
    const active = rows.filter((a) => a.archivedAt == null);
    const out = [];
    for (const a of active) {
      // A standing (unitId-less) assignment has no unit to describe.
      const unit = a.unitId ? await ctx.db.get(a.unitId) : null;
      out.push({
        id: a._id as string,
        title: a.title ?? unit?.title ?? "Assignment",
        unitTitle: unit?.title ?? null,
        description: unit?.description ?? null,
        scholarIds: (a.scholarIds as string[]) ?? [],
      });
    }
    return out;
  },
});

/**
 * Internal: insert a placeholder portfolioItem row the instant a teacher
 * starts an ingest, so the UI shows a spinner immediately. ingestScan picks
 * up the placeholderItemId, patches it through extracting/matching states,
 * then deletes it once the real segment row(s) land. If the action throws
 * before it gets to delete, the cron sweep (sweepStaleProcessing) marks the
 * row as `error` after 10 min so it falls off the live feed.
 *
 * Kept separate from `insertSegment` because a single ingest can produce
 * MULTIPLE segment rows (a stacked-PDF scan) — the placeholder is 1:1 with
 * the upload action, not 1:1 with the final items.
 */
export const insertPlaceholder = internalMutation({
  args: {
    source: v.union(
      v.literal("google_drive"),
      v.literal("upload"),
      v.literal("photo"),
    ),
    title: v.string(),
    fileStorageId: v.id("_storage"),
    fileMimeType: v.optional(v.string()),
    fileSizeBytes: v.optional(v.number()),
    driveFileId: v.optional(v.string()),
    uploadedBy: v.id("users"),
    institutionId: v.optional(v.id("institutions")),
  },
  handler: async (ctx, args) => await insertPlaceholderRow(ctx, args),
});

/** The in-flight inbox row an upload, pick or retry shows while it's read. */
async function insertPlaceholderRow(
  ctx: Pick<MutationCtx, "db">,
  args: {
    source: "google_drive" | "upload" | "photo";
    title: string;
    fileStorageId: Id<"_storage">;
    fileMimeType?: string;
    fileSizeBytes?: number;
    driveFileId?: string;
    uploadedBy: Id<"users">;
    institutionId?: Id<"institutions">;
  },
): Promise<Id<"portfolioItems">> {
  return await ctx.db.insert("portfolioItems", {
    title: args.title,
    source: args.source,
    fileStorageId: args.fileStorageId,
    fileMimeType: args.fileMimeType,
    fileSizeBytes: args.fileSizeBytes,
    driveFileId: args.driveFileId,
    uploadedBy: args.uploadedBy,
    institutionId: args.institutionId,
    matchStatus: "unmatched",
    processingStatus: "pending",
    familyVisibility: "staff_only",
  });
}

/**
 * Internal: delete a placeholder iff it's safe to drop. Two gates:
 *
 *   1. processingStatus must still be in-flight (pending/extracting/matching),
 *      or "error" from the stale sweep racing a run that then finished (only
 *      a finished run calls this). A "ready" row already settled and isn't
 *      ours to delete.
 *   2. The teacher hasn't manually triaged the row mid-flight. The classifier
 *      ("matching" state) takes a few seconds, and a teacher who picks
 *      Scholar/Activity during that window must not have their decision
 *      silently vaporized when ingestScan replaces the placeholder with real
 *      segment rows. If matchStatus or assignmentStatus is "confirmed", we
 *      leave the placeholder as a real item alongside whatever segments
 *      ingestScan inserts — slight duplication beats silent data loss.
 */
export const deletePlaceholderIfPending = internalMutation({
  args: { itemId: v.id("portfolioItems") },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) return { deleted: false };
    // "error" counts too: only a run that finished calls this, so an error on
    // its own placeholder was the stale sweep firing while the read was still
    // going. Left behind, that row would surface in the inbox as a failure
    // sharing a live item's file.
    const inFlight =
      item.processingStatus === "pending" ||
      item.processingStatus === "extracting" ||
      item.processingStatus === "matching" ||
      item.processingStatus === "error";
    if (!inFlight) return { deleted: false };
    // Teacher already triaged it — promote, don't delete.
    if (item.matchStatus === "confirmed" || item.assignmentStatus === "confirmed") {
      await ctx.db.patch(args.itemId, { processingStatus: "ready" });
      // Now "ready" and teacher-triaged — same hand-off as aiPatchProcessingStatus.
      await reconcilePortfolioMaterialization(ctx, args.itemId);
      return { deleted: false, promoted: true };
    }
    await ctx.db.delete(args.itemId);
    return { deleted: true };
  },
});

/**
 * Internal: sweep portfolioItems stuck in pending/extracting/matching past a
 * 10-minute cutoff and mark them `error`. The live scannerFeed already
 * filters these out of the in-progress section by _creationTime, but the DB
 * rows themselves linger, which (a) clogs status-keyed indexes and (b) shows
 * up as a stuck placeholder if a teacher pokes around the underlying tables.
 * Run by the "sweep stale portfolio ingest" cron every 5 min.
 */
export const sweepStaleProcessing = internalMutation({
  args: {},
  handler: async (ctx) => {
    const STALE_MS = 10 * 60 * 1000;
    const cutoff = Date.now() - STALE_MS;
    const stuck = ["pending", "extracting", "matching"] as const;
    let marked = 0;
    for (const status of stuck) {
      const rows = await ctx.db
        .query("portfolioItems")
        .withIndex("by_processingStatus", (q) => q.eq("processingStatus", status))
        .collect();
      for (const r of rows) {
        if (r._creationTime < cutoff) {
          await ctx.db.patch(r._id, {
            processingStatus: "error",
            processingError: "Processing timed out — ingest action did not complete",
          });
          marked++;
        }
      }
    }
    return { marked };
  },
});

/**
 * Internal: swap an item's stored file for a new one (used to bake in a
 * rotation on the manual-upload path), deleting the old blob.
 */
export const aiReplaceFile = internalMutation({
  args: {
    itemId: v.id("portfolioItems"),
    newStorageId: v.id("_storage"),
  },
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.itemId);
    if (!item) return;
    if (item.fileStorageId && item.fileStorageId !== args.newStorageId) {
      try {
        await ctx.storage.delete(item.fileStorageId);
      } catch {
        // ignore
      }
    }
    await ctx.db.patch(args.itemId, { fileStorageId: args.newStorageId });
  },
});

// ── Test/fixture helpers (dev-only, internal — not browser-reachable) ────

/**
 * Insert a portfolio item directly in a target state, bypassing storage +
 * the extraction action. Used by tests and dev verification so we don't burn
 * Claude credits round-tripping a fake scan. Only ever pointed at test data.
 */
export const adminFixtureInsert = internalMutation({
  args: {
    scholarId: v.optional(v.id("users")),
    title: v.string(),
    source: v.union(
      v.literal("google_drive"),
      v.literal("manual"),
      v.literal("upload"),
      v.literal("photo"),
    ),
    fileMimeType: v.optional(v.string()),
    driveFileId: v.optional(v.string()),
    detectedName: v.optional(v.string()),
    aiCaption: v.optional(v.string()),
    matchStatus: v.union(
      v.literal("unmatched"),
      v.literal("ambiguous"),
      v.literal("matched"),
      v.literal("confirmed"),
    ),
    assignmentId: v.optional(v.id("assignments")),
    assignmentStatus: v.optional(
      v.union(
        v.literal("unresolved"),
        v.literal("matched"),
        v.literal("confirmed"),
        v.literal("none"),
      ),
    ),
    processingStatus: v.union(
      v.literal("pending"),
      v.literal("extracting"),
      v.literal("matching"),
      v.literal("ready"),
      v.literal("error"),
    ),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("portfolioItems", {
      scholarId: args.scholarId,
      title: args.title,
      source: args.source,
      fileMimeType: args.fileMimeType,
      driveFileId: args.driveFileId,
      detectedName: args.detectedName,
      aiCaption: args.aiCaption,
      matchStatus: args.matchStatus,
      assignmentId: args.assignmentId,
      assignmentStatus: args.assignmentStatus,
      processingStatus: args.processingStatus,
      familyVisibility:
        args.assignmentId &&
        (args.assignmentStatus === "matched" ||
          args.assignmentStatus === "confirmed")
          ? "attributed_families"
          : "staff_only",
    });
  },
});
