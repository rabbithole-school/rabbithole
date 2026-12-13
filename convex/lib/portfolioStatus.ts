// Pure resolution logic for inbox/portfolio items. An item has TWO fields a
// human (or the AI) can resolve:
//   - scholar    (matchStatus + scholarId)
//   - assignment (assignmentStatus + assignmentId)
// Only the scholar is required: a scan tagged with a scholar and no
// assignment is a finished state (Andy, 2026-12-10), so the upload queue's
// "To review" list and badge hold only scans with no scholar. "Filed" in the
// sticky, content-gating sense (`isProcessed`, `hasBeenFiled`) still means
// both fields are resolved. Kept pure so the bucket logic is unit-testable
// and shared between the scanner-feed query and any other surface.

export interface ResolvableItem {
  matchStatus: "unmatched" | "ambiguous" | "matched" | "confirmed";
  scholarId?: unknown | null;
  assignmentStatus?: "unresolved" | "matched" | "confirmed" | "none" | null;
}

/** Scholar is decided: auto-matched or teacher-confirmed, with an id present. */
export function scholarResolved(item: ResolvableItem): boolean {
  return (
    (item.matchStatus === "matched" || item.matchStatus === "confirmed") &&
    item.scholarId != null
  );
}

/**
 * Assignment is decided: AI-matched, teacher-confirmed, or explicitly "none"
 * (not assignment-related). `undefined`/"unresolved" means still open.
 */
export function assignmentResolved(item: ResolvableItem): boolean {
  const s = item.assignmentStatus;
  return s === "matched" || s === "confirmed" || s === "none";
}

/** Fully filed — both axes resolved. */
export function isProcessed(item: ResolvableItem): boolean {
  return scholarResolved(item) && assignmentResolved(item);
}

/**
 * Sticky filed-ness: the item is filed now, or was filed at some point
 * (`firstFiledAt`). A filed scan is a scholar's work, so its CONTENT (file,
 * thumbnail, OCR text, caption) is a teaching-staff read even if it is later
 * unfiled back into the inbox. Rows that predate the stamp count as filed only
 * while both axes are resolved — an unfile that happened before the stamp
 * existed cannot be reconstructed.
 */
export function hasBeenFiled(
  item: ResolvableItem & { firstFiledAt?: number | null },
): boolean {
  return item.firstFiledAt != null || isProcessed(item);
}

/**
 * Needs a human to say whose work it is. An open assignment doesn't count:
 * staff can still file one from the Filed list, but it doesn't wait in the
 * queue or the badge.
 */
export function needsReview(item: ResolvableItem): boolean {
  return !scholarResolved(item);
}

/** Which fields are still open — drives what pickers the review row shows. */
export function openFields(item: ResolvableItem): {
  scholar: boolean;
  assignment: boolean;
} {
  return {
    scholar: !scholarResolved(item),
    assignment: !assignmentResolved(item),
  };
}

/**
 * Decide the assignment field for an ingested item from the AI's guess.
 * Conservative (per spec — don't classify when uncertain):
 *   - no active assignments at all → "none" (nothing to tag)
 *   - guessed a real assignment AND the matched scholar is enrolled → "matched"
 *   - otherwise → "unresolved" (teacher reviews)
 */
export function resolveAssignment(
  guessId: string | null | undefined,
  scholarId: string | null | undefined,
  assignments: { id: string; scholarIds: string[] }[],
): { assignmentId?: string; assignmentStatus: "unresolved" | "matched" | "none" } {
  if (assignments.length === 0) return { assignmentStatus: "none" };
  if (!guessId || !scholarId) return { assignmentStatus: "unresolved" };
  const a = assignments.find((x) => x.id === guessId);
  if (!a) return { assignmentStatus: "unresolved" };
  if (!a.scholarIds.includes(scholarId)) return { assignmentStatus: "unresolved" };
  return { assignmentId: guessId, assignmentStatus: "matched" };
}

/**
 * Whether an item's staff-only setting is a teacher's choice rather than a
 * default. A scan waits staff-only until a teacher files it; filing it, to an
 * assignment or to "No assignment", shares it with the families of its
 * scholars (Andy, 2026-12-02: a scan with no assignment may be shared and
 * shown in the portfolio). Staff-only was chosen when a teacher set it with
 * the share button (`familyVisibilitySetAt`), or, on rows from before that
 * stamp, when the item has an assignment: filing to an assignment always
 * shared, so staff-only there was set by hand. A refile keeps a choice.
 */
export function staffOnlyWasChosen(item: {
  familyVisibility?: "staff_only" | "attributed_families" | null;
  familyVisibilitySetAt?: number | null;
  assignmentId?: unknown | null;
}): boolean {
  if (item.familyVisibility !== "staff_only") return false;
  return item.familyVisibilitySetAt != null || item.assignmentId != null;
}

/**
 * Sources a teacher curates by hand: capture-station builds and
 * decibel-meter talks start staff-only on purpose. Filing one as
 * "No assignment" leaves its family sharing as it was.
 */
export function isHandCuratedSource(source: string | null | undefined): boolean {
  return source === "capture_station" || source === "decibel_meter";
}
