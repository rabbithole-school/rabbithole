import { convexTest, type TestConvex } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { INSTITUTION_DRIVE_SYNC_SCOPES } from "../lib/google";
import { plainScanFailureReason } from "../lib/scanFailureReason";
import {
  grantStaffCapability,
  seedOperationsStaff,
  seedScholarInInstitution,
  seedStaffWithMembership,
  seedTestInstitution,
} from "./institutionTestHelpers";
// The retry chains below schedule these "use node" actions; load them outside
// finishAllScheduledFunctions' pump budget.
import "../driveSync";
import "../portfolioActions";

// Why this file: on 2026-11-23 a scanner-folder PDF failed intake five times,
// was dead-lettered, and showed up nowhere (no portfolio item, no name on the
// claim row), so nobody noticed for a day. An upload whose placeholder
// errored was equally invisible: scannerFeed never returned error rows. These
// tests pin the fix: both kinds reach the inbox's "Couldn't read" section,
// with a name, a time and a plain reason, scoped to the school, and both can
// be retried or deleted.

// A guard, not a fixture: nothing here may reach Anthropic for real.
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      create: () => {
        throw new Error("unexpected Anthropic call in a hermetic test");
      },
    };
  },
}));

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

type T = TestConvex<typeof schema>;

async function withUser(t: T, userId: Id<"users">) {
  const sessionId = await t.run((ctx) =>
    ctx.db.insert("authSessions", {
      userId,
      expirationTime: Date.now() + 60 * 60 * 1000,
    }),
  );
  return t.withIdentity({
    subject: `${userId}|${sessionId}`,
    issuer: "https://convex.dev",
  });
}

async function twoSchools(t: T) {
  const schoolId = await seedTestInstitution(t, { slug: "kahale-school", name: "Kahale School" });
  const otherId = await seedTestInstitution(t, { slug: "makani-school", name: "Makani School" });
  const opsId = await seedOperationsStaff(t, { institutionId: schoolId, username: "sloane-ops" });
  const otherOpsId = await seedOperationsStaff(t, { institutionId: otherId, username: "hoku-ops" });
  return { schoolId, otherId, opsId, otherOpsId };
}

/** Drive one folder-sync claim through every automatic attempt. */
async function deadLetter(
  t: T,
  institutionId: Id<"institutions">,
  driveFileId: string,
  fileName: string,
  reason: string,
) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const claim = await t.mutation(internal.portfolioIngestions.claimDriveFile, {
      institutionId,
      driveFileId,
      fileName,
    });
    if (claim.kind !== "claimed") throw new Error(`attempt ${attempt}: ${claim.kind}`);
    const failed = await t.mutation(internal.portfolioIngestions.failDriveFile, {
      institutionId,
      driveFileId,
      claimToken: claim.claimToken,
      reason,
    });
    // Skip the backoff wait so the next attempt can claim.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("driveFileIngestions")
        .withIndex("by_institution_drive_file", (q) =>
          q.eq("institutionId", institutionId).eq("driveFileId", driveFileId),
        )
        .unique();
      if (row && row.retryAt != null) await ctx.db.patch(row._id, { retryAt: 0 });
    });
    if (attempt === 5) expect(failed).toEqual({ failed: true, deadLettered: true });
  }
  return await t.run(async (ctx) => {
    const row = await ctx.db
      .query("driveFileIngestions")
      .withIndex("by_institution_drive_file", (q) =>
        q.eq("institutionId", institutionId).eq("driveFileId", driveFileId),
      )
      .unique();
    if (!row) throw new Error("claim row missing");
    return row;
  });
}

const MAX_TOKENS_ERROR = "Claude returned empty text (stop_reason: max_tokens)";

let restoreFetch: (() => void) | null = null;
afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("plainScanFailureReason", () => {
  test("words the errors intake actually produces for staff", () => {
    expect(plainScanFailureReason(MAX_TOKENS_ERROR)).toBe(
      "The scan was too long to read in one go.",
    );
    expect(
      plainScanFailureReason("Processing timed out — ingest action did not complete"),
    ).toBe("Reading it took too long and stopped.");
    expect(plainScanFailureReason("Drive metadata failed (404)")).toBe(
      "The file isn’t in Google Drive anymore, or can’t be opened.",
    );
    expect(plainScanFailureReason("Drive download failed (500): backend error")).toBe(
      "Couldn’t download it from Google Drive.",
    );
    expect(
      plainScanFailureReason(
        "Failed to parse PDF document (line:0 col:0 offset=0): No PDF header found",
      ),
    ).toBe("The PDF couldn’t be opened.");
    expect(plainScanFailureReason("Unexpected end of JSON input")).toBe(
      "The reader couldn’t make sense of the pages.",
    );
    expect(plainScanFailureReason("529 overloaded_error")).toBe(
      "The reader was busy. Trying again usually works.",
    );
    expect(plainScanFailureReason(undefined)).toBe(
      "Something went wrong while reading it.",
    );
    expect(plainScanFailureReason("ECONNRESET")).toBe(
      "Something went wrong while reading it.",
    );
  });
});

describe("a dead-lettered scanner-folder file", () => {
  test("shows in its own school's inbox with a name, a time and a plain reason", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId, otherOpsId } = await twoSchools(t);
    const row = await deadLetter(t, schoolId, "drive-long-stack", "Scan 2026-11-23 0914.pdf", MAX_TOKENS_ERROR);

    const asOps = await withUser(t, opsId);
    const feed = await asOps.query(api.portfolio.scannerFeed, {});
    expect(feed.failed).toEqual([
      {
        kind: "drive",
        ingestionId: row._id,
        fileName: "Scan 2026-11-23 0914.pdf",
        receivedAt: row._creationTime,
        reason: "The scan was too long to read in one go.",
        canRetry: true,
      },
    ]);
    // The header badge counts it, so a closed drawer still says something is wrong.
    expect((await asOps.query(api.portfolio.scannerCounts, {})).failed).toBe(1);

    // Another school's operations staff never see it, and can't act on it.
    const asOther = await withUser(t, otherOpsId);
    expect((await asOther.query(api.portfolio.scannerFeed, {})).failed).toEqual([]);
    expect((await asOther.query(api.portfolio.scannerCounts, {})).failed).toBe(0);
    await expect(
      asOther.mutation(api.portfolio.retryFailedDriveFile, { ingestionId: row._id }),
    ).rejects.toThrow(/outside your school/);
    await expect(
      asOther.mutation(api.portfolio.removeFailedDriveFile, { ingestionId: row._id }),
    ).rejects.toThrow(/outside your school/);
  });

  test("a file still in automatic backoff is not shown as failed", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId } = await twoSchools(t);
    const claim = await t.mutation(internal.portfolioIngestions.claimDriveFile, {
      institutionId: schoolId,
      driveFileId: "drive-blip",
      fileName: "Blip.pdf",
    });
    if (claim.kind !== "claimed") throw new Error("expected claim");
    await t.mutation(internal.portfolioIngestions.failDriveFile, {
      institutionId: schoolId,
      driveFileId: "drive-blip",
      claimToken: claim.claimToken,
      reason: "529 overloaded_error",
    });
    const asOps = await withUser(t, opsId);
    expect((await asOps.query(api.portfolio.scannerFeed, {})).failed).toEqual([]);
  });

  test("Try again resets the claim and gives it one more attempt", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId } = await twoSchools(t);
    const row = await deadLetter(t, schoolId, "drive-retry-me", "Retry me.pdf", MAX_TOKENS_ERROR);
    expect(
      await t.mutation(internal.portfolioIngestions.claimDriveFile, {
        institutionId: schoolId,
        driveFileId: "drive-retry-me",
      }),
    ).toEqual({ kind: "deadLettered" });

    const asOps = await withUser(t, opsId);
    // Fake timers hold the scheduled retry action so this test can play the
    // claimant itself; the next test runs the real action.
    vi.useFakeTimers();
    await asOps.mutation(api.portfolio.retryFailedDriveFile, { ingestionId: row._id });
    expect((await asOps.query(api.portfolio.scannerFeed, {})).failed).toEqual([]);

    const claim = await t.mutation(internal.portfolioIngestions.claimDriveFile, {
      institutionId: schoolId,
      driveFileId: "drive-retry-me",
    });
    expect(claim.kind).toBe("claimed");
    if (claim.kind !== "claimed") throw new Error("expected claim");
    // One failure sends it straight back, with the new reason.
    expect(
      await t.mutation(internal.portfolioIngestions.failDriveFile, {
        institutionId: schoolId,
        driveFileId: "drive-retry-me",
        claimToken: claim.claimToken,
        reason: "Drive download failed (500): backend error",
      }),
    ).toEqual({ failed: true, deadLettered: true });
    const feed = await asOps.query(api.portfolio.scannerFeed, {});
    expect(feed.failed).toMatchObject([
      { kind: "drive", fileName: "Retry me.pdf", reason: "Couldn’t download it from Google Drive." },
    ]);
    // The scheduled action now finds the file already settled and stops.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  test("the retry action reads the file as the folder's identity; a vanished file comes back with a reason", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId } = await twoSchools(t);
    const credId = await t.mutation(internal.driveSyncState.upsertCredentialInternal, {
      institutionId: schoolId,
      identityType: "google_oauth",
      email: "scanner@kahale.example.com",
      scopes: [...INSTITUTION_DRIVE_SYNC_SCOPES],
      accessToken: "ya29.kahale-folder",
      expiresAt: Date.now() + 60 * 60 * 1000,
    });
    await t.mutation(internal.driveSyncState.upsertConfigInternal, {
      institutionId: schoolId,
      folderId: "kahale-scans",
      credentialRef: credId,
    });
    const row = await deadLetter(t, schoolId, "drive-moved-away", "Moved away.pdf", MAX_TOKENS_ERROR);

    let metadataAuth: string | undefined;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url);
      if (href.includes("/drive/v3/files/drive-moved-away?fields=")) {
        metadataAuth = (init?.headers as Record<string, string>)?.Authorization;
        return new Response("not found", { status: 404 });
      }
      throw new Error(`unexpected fetch: ${href}`);
    }) as typeof fetch;
    restoreFetch = () => (globalThis.fetch = realFetch);

    const asOps = await withUser(t, opsId);
    vi.useFakeTimers();
    await asOps.mutation(api.portfolio.retryFailedDriveFile, { ingestionId: row._id });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();

    expect(metadataAuth).toBe("Bearer ya29.kahale-folder");
    const feed = await asOps.query(api.portfolio.scannerFeed, {});
    expect(feed.failed).toMatchObject([
      {
        kind: "drive",
        ingestionId: row._id,
        fileName: "Moved away.pdf",
        reason: "The file isn’t in Google Drive anymore, or can’t be opened.",
      },
    ]);
  });

  test("Delete clears it and keeps the folder sync from taking it again", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId } = await twoSchools(t);
    const row = await deadLetter(t, schoolId, "drive-junk", "Blank page.pdf", MAX_TOKENS_ERROR);

    const asOps = await withUser(t, opsId);
    await asOps.mutation(api.portfolio.removeFailedDriveFile, { ingestionId: row._id });
    expect((await asOps.query(api.portfolio.scannerFeed, {})).failed).toEqual([]);
    expect(
      await t.mutation(internal.portfolioIngestions.claimDriveFile, {
        institutionId: schoolId,
        driveFileId: "drive-junk",
      }),
    ).toEqual({ kind: "alreadyHandled" });
    expect(await t.query(internal.portfolio.knownDriveFileIds, {})).toContain("drive-junk");
  });
});

describe("an upload whose placeholder errored", () => {
  test("keeps its file, shows as failed, and Try again re-reads it", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId, otherOpsId } = await twoSchools(t);
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob(["not a pdf"], { type: "application/pdf" })),
    );
    const placeholderItemId = await t.mutation(internal.portfolio.insertPlaceholder, {
      source: "upload",
      title: "Field notes.pdf",
      fileStorageId: storageId,
      fileMimeType: "application/pdf",
      uploadedBy: opsId,
      institutionId: schoolId,
    });

    // The real intake run, failing in its catch (an unreadable PDF).
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const result = await t.action(internal.portfolioActions.ingestScan, {
      source: "upload",
      originalStorageId: storageId,
      fileMimeType: "application/pdf",
      title: "Field notes.pdf",
      placeholderItemId,
      institutionId: schoolId,
    });
    vi.unstubAllEnvs();
    expect(result.created).toBe(0);
    expect(result.error).toMatch(/PDF/);
    // The errored row still owns a file that exists, so it can be retried.
    expect(await t.run((ctx) => ctx.db.system.get(storageId))).not.toBeNull();

    const asOps = await withUser(t, opsId);
    const feed = await asOps.query(api.portfolio.scannerFeed, {});
    expect(feed.failed).toMatchObject([
      {
        kind: "item",
        itemId: placeholderItemId,
        fileName: "Field notes.pdf",
        reason: "The PDF couldn’t be opened.",
        canRetry: true,
      },
    ]);
    expect((await asOps.query(api.portfolio.scannerCounts, {})).failed).toBe(1);
    const asOther = await withUser(t, otherOpsId);
    expect((await asOther.query(api.portfolio.scannerFeed, {})).failed).toEqual([]);
    await expect(
      asOther.mutation(api.portfolio.retryFailedItem, { itemId: placeholderItemId }),
    ).rejects.toThrow();

    vi.useFakeTimers();
    await asOps.mutation(api.portfolio.retryFailedItem, { itemId: placeholderItemId });
    const afterRetry = await asOps.query(api.portfolio.scannerFeed, {});
    expect(afterRetry.failed).toEqual([]);
    // A fresh placeholder on the same file, so the spinner shows it.
    expect(afterRetry.processing).toMatchObject([
      { title: "Field notes.pdf", processingStatus: "pending" },
    ]);
    expect(await t.run((ctx) => ctx.db.get(placeholderItemId))).toBeNull();
    const fresh = await t.run((ctx) =>
      ctx.db
        .query("portfolioItems")
        .withIndex("by_processingStatus", (q) => q.eq("processingStatus", "pending"))
        .unique(),
    );
    expect(fresh?.fileStorageId).toBe(storageId);
    // Without a key the scheduled read fails fast and lands back in the inbox.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
    expect((await asOps.query(api.portfolio.scannerFeed, {})).failed).toMatchObject([
      { kind: "item", itemId: fresh?._id, reason: "Scan reading isn’t switched on here." },
    ]);
  });

  test("an errored row whose file is gone offers only Delete", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId } = await twoSchools(t);
    const itemId = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["gone"]));
      await ctx.storage.delete(storageId);
      return await ctx.db.insert("portfolioItems", {
        institutionId: schoolId,
        title: "Old upload.pdf",
        source: "upload",
        fileStorageId: storageId,
        matchStatus: "unmatched",
        processingStatus: "error",
        processingError: "Processing timed out — ingest action did not complete",
        familyVisibility: "staff_only",
      });
    });
    const asOps = await withUser(t, opsId);
    expect((await asOps.query(api.portfolio.scannerFeed, {})).failed).toMatchObject([
      { kind: "item", itemId, reason: "Reading it took too long and stopped.", canRetry: false },
    ]);
    await expect(
      asOps.mutation(api.portfolio.retryFailedItem, { itemId }),
    ).rejects.toThrow(/file is gone/);
    await asOps.mutation(api.portfolio.deleteItem, { itemId });
    expect((await asOps.query(api.portfolio.scannerFeed, {})).failed).toEqual([]);
  });
});

describe("review follow-ups", () => {
  test("a dead-lettered file someone already deleted stays hidden and can't be retried", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId } = await twoSchools(t);
    const row = await deadLetter(t, schoolId, "drive-deleted", "Deleted.pdf", MAX_TOKENS_ERROR);
    await t.run((ctx) =>
      ctx.db.insert("driveFileDismissals", {
        driveFileId: "drive-deleted",
        institutionId: schoolId,
        dismissedBy: opsId,
      }),
    );
    const asOps = await withUser(t, opsId);
    expect((await asOps.query(api.portfolio.scannerFeed, {})).failed).toEqual([]);
    expect((await asOps.query(api.portfolio.scannerCounts, {})).failed).toBe(0);
    await expect(
      asOps.mutation(api.portfolio.retryFailedDriveFile, { ingestionId: row._id }),
    ).rejects.toThrow(/already in the inbox, or was deleted/);
  });

  test("retrying an errored upload needs operations access at its school", async () => {
    const t = convexTest(schema, modules);
    const { schoolId } = await twoSchools(t);
    const nurseId = await seedStaffWithMembership(t, {
      institutionId: schoolId,
      role: "staff",
      username: "lehua-health",
    });
    await grantStaffCapability(t, nurseId, schoolId, "health:manage");
    const itemId = await t.run(async (ctx) =>
      ctx.db.insert("portfolioItems", {
        institutionId: schoolId,
        title: "Errored.pdf",
        source: "upload",
        fileStorageId: await ctx.storage.store(new Blob(["x"])),
        matchStatus: "unmatched",
        processingStatus: "error",
        familyVisibility: "staff_only",
      }),
    );
    const asNurse = await withUser(t, nurseId);
    await expect(
      asNurse.mutation(api.portfolio.retryFailedItem, { itemId }),
    ).rejects.toThrow(/outside your school/);
  });

  test("Try again on an errored upload tears down a filing made mid-read but keeps the file", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId } = await twoSchools(t);
    const scholarId = await seedScholarInInstitution(t, {
      institutionId: schoolId,
      name: "Kai Kahale",
      username: "kai-fixture",
    });
    const { itemId, storageId } = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["x"], { type: "application/pdf" }));
      const itemId = await ctx.db.insert("portfolioItems", {
        institutionId: schoolId,
        title: "Filed mid-read.pdf",
        source: "upload",
        fileStorageId: storageId,
        fileMimeType: "application/pdf",
        scholarId,
        matchStatus: "confirmed",
        processingStatus: "error",
        familyVisibility: "staff_only",
      });
      await ctx.db.insert("portfolioAttributions", {
        portfolioItemId: itemId,
        scholarId,
        attributedAt: Date.now(),
      });
      return { itemId, storageId };
    });
    const asOps = await withUser(t, opsId);
    vi.useFakeTimers();
    await asOps.mutation(api.portfolio.retryFailedItem, { itemId });
    expect(
      await t.run((ctx) =>
        ctx.db
          .query("portfolioAttributions")
          .withIndex("by_item", (q) => q.eq("portfolioItemId", itemId))
          .collect(),
      ),
    ).toEqual([]);
    expect(await t.run((ctx) => ctx.db.get(itemId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.system.get(storageId))).not.toBeNull();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  test("an errored placeholder whose scan landed anyway is not a failure", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId } = await twoSchools(t);
    const itemId = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["x"], { type: "application/pdf" }));
      // The stale sweep marked the placeholder while the read finished and
      // filed a segment on the same file.
      await ctx.db.insert("portfolioItems", {
        institutionId: schoolId,
        title: "Landed.pdf",
        source: "upload",
        fileStorageId: storageId,
        matchStatus: "unmatched",
        processingStatus: "ready",
        familyVisibility: "staff_only",
      });
      return await ctx.db.insert("portfolioItems", {
        institutionId: schoolId,
        title: "Landed.pdf",
        source: "upload",
        fileStorageId: storageId,
        matchStatus: "unmatched",
        processingStatus: "error",
        processingError: "Processing timed out — ingest action did not complete",
        familyVisibility: "staff_only",
      });
    });
    const asOps = await withUser(t, opsId);
    expect((await asOps.query(api.portfolio.scannerFeed, {})).failed).toEqual([]);
    await expect(
      asOps.mutation(api.portfolio.retryFailedItem, { itemId }),
    ).rejects.toThrow(/file is gone/);
  });

  test("a finished run drops its own placeholder even after the stale sweep marked it", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId } = await twoSchools(t);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["x"])));
    const placeholderId = await t.mutation(internal.portfolio.insertPlaceholder, {
      source: "upload",
      title: "Slow.pdf",
      fileStorageId: storageId,
      uploadedBy: opsId,
      institutionId: schoolId,
    });
    await t.mutation(internal.portfolio.aiPatchProcessingStatus, {
      itemId: placeholderId,
      status: "error",
      error: "Processing timed out — ingest action did not complete",
    });
    expect(
      await t.mutation(internal.portfolio.deletePlaceholderIfPending, { itemId: placeholderId }),
    ).toEqual({ deleted: true });
  });

  test("a Drive-picked image files a new item instead of matching its own placeholder", async () => {
    const t = convexTest(schema, modules);
    const { schoolId, opsId } = await twoSchools(t);
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob(["img"], { type: "image/jpeg" })),
    );
    const placeholderId = await t.mutation(internal.portfolio.insertPlaceholder, {
      source: "google_drive",
      title: "Whiteboard.jpg",
      fileStorageId: storageId,
      fileMimeType: "image/jpeg",
      driveFileId: "drive-picked-image",
      uploadedBy: opsId,
      institutionId: schoolId,
    });
    const segmentId = await t.mutation(internal.portfolio.insertSegment, {
      source: "google_drive",
      driveFileId: "drive-picked-image",
      title: "Whiteboard.jpg",
      fileStorageId: storageId,
      fileMimeType: "image/jpeg",
      matchStatus: "unmatched",
      assignmentStatus: "none",
      institutionId: schoolId,
    });
    expect(segmentId).not.toBe(placeholderId);
    await t.mutation(internal.portfolio.deletePlaceholderIfPending, { itemId: placeholderId });
    const segment = await t.run((ctx) => ctx.db.get(segmentId));
    expect(segment).toMatchObject({ processingStatus: "ready", fileStorageId: storageId });
  });

  test("a legacy claim with no school never runs against another school's folder", async () => {
    const t = convexTest(schema, modules);
    const { schoolId } = await twoSchools(t);
    const credId = await t.mutation(internal.driveSyncState.upsertCredentialInternal, {
      institutionId: schoolId,
      identityType: "google_oauth",
      email: "scanner@kahale.example.com",
      scopes: [...INSTITUTION_DRIVE_SYNC_SCOPES],
      accessToken: "ya29.kahale-folder",
      expiresAt: Date.now() + 60 * 60 * 1000,
    });
    await t.mutation(internal.driveSyncState.upsertConfigInternal, {
      institutionId: schoolId,
      folderId: "kahale-scans",
      credentialRef: credId,
    });
    await t.run((ctx) =>
      ctx.db.insert("driveFileIngestions", {
        driveFileId: "legacy-claim",
        status: "failed",
        claimToken: "old",
        claimedAt: 0,
        attempts: 5,
        retryAt: 0,
        failureReason: MAX_TOKENS_ERROR,
      }),
    );
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: RequestInfo | URL) => {
      throw new Error(`unexpected fetch: ${String(url)}`);
    }) as typeof fetch;
    restoreFetch = () => (globalThis.fetch = realFetch);

    await t.action(internal.driveSync.retryDriveFile, { driveFileId: "legacy-claim" });
    const row = await t.run((ctx) =>
      ctx.db
        .query("driveFileIngestions")
        .withIndex("by_institution_drive_file", (q) =>
          q.eq("institutionId", undefined).eq("driveFileId", "legacy-claim"),
        )
        .unique(),
    );
    // Settled back into the inbox, not stranded as "claimed".
    expect(row).toMatchObject({ status: "failed", failureReason: "Scanner folder is not connected" });
    expect(row?.retryAt).toBeUndefined();
  });
});
