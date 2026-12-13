import { describe, expect, test } from "vitest";
import {
  scholarResolved,
  assignmentResolved,
  isProcessed,
  needsReview,
  openFields,
  resolveAssignment,
  staffOnlyWasChosen,
  isHandCuratedSource,
  type ResolvableItem,
} from "../lib/portfolioStatus";

// Pure tests for the two-axis (scholar + assignment) resolution logic. The
// scanner inbox's To Review / Processed split keys off the scholar alone;
// "filed" for content gating still needs both axes.

const item = (over: Partial<ResolvableItem>): ResolvableItem => ({
  matchStatus: "unmatched",
  scholarId: null,
  assignmentStatus: "unresolved",
  ...over,
});

describe("scholarResolved", () => {
  test("matched/confirmed WITH an id", () => {
    expect(scholarResolved(item({ matchStatus: "matched", scholarId: "s1" }))).toBe(true);
    expect(scholarResolved(item({ matchStatus: "confirmed", scholarId: "s1" }))).toBe(true);
  });
  test("matched WITHOUT an id is not resolved", () => {
    expect(scholarResolved(item({ matchStatus: "matched", scholarId: null }))).toBe(false);
  });
  test("unmatched/ambiguous never resolved", () => {
    expect(scholarResolved(item({ matchStatus: "unmatched", scholarId: "s1" }))).toBe(false);
    expect(scholarResolved(item({ matchStatus: "ambiguous", scholarId: "s1" }))).toBe(false);
  });
});

describe("assignmentResolved", () => {
  test("matched/confirmed/none are resolved", () => {
    expect(assignmentResolved(item({ assignmentStatus: "matched" }))).toBe(true);
    expect(assignmentResolved(item({ assignmentStatus: "confirmed" }))).toBe(true);
    expect(assignmentResolved(item({ assignmentStatus: "none" }))).toBe(true);
  });
  test("unresolved / undefined are open", () => {
    expect(assignmentResolved(item({ assignmentStatus: "unresolved" }))).toBe(false);
    expect(assignmentResolved(item({ assignmentStatus: undefined }))).toBe(false);
  });
});

describe("isProcessed / needsReview", () => {
  test("processed needs BOTH axes", () => {
    expect(isProcessed(item({ matchStatus: "matched", scholarId: "s1", assignmentStatus: "none" }))).toBe(true);
    expect(isProcessed(item({ matchStatus: "matched", scholarId: "s1", assignmentStatus: "unresolved" }))).toBe(false);
    expect(isProcessed(item({ matchStatus: "unmatched", scholarId: null, assignmentStatus: "none" }))).toBe(false);
  });
  test("needsReview asks only whether a scholar is settled", () => {
    const filed = item({ matchStatus: "confirmed", scholarId: "s1", assignmentStatus: "confirmed" });
    expect(needsReview(filed)).toBe(false);
    expect(needsReview(item({}))).toBe(true);
  });
  test("a scholar with no assignment is finished, not waiting for review", () => {
    for (const assignmentStatus of ["unresolved", undefined] as const) {
      const scholarOnly = item({ matchStatus: "matched", scholarId: "s1", assignmentStatus });
      expect(needsReview(scholarOnly)).toBe(false);
      // ...but it is not "filed" for content gating until both axes resolve.
      expect(isProcessed(scholarOnly)).toBe(false);
    }
  });
  test("no settled scholar needs review whatever the assignment says", () => {
    expect(needsReview(item({ matchStatus: "ambiguous", scholarId: "s1", assignmentStatus: "confirmed" }))).toBe(true);
    expect(needsReview(item({ matchStatus: "unmatched", scholarId: null, assignmentStatus: "none" }))).toBe(true);
    expect(needsReview(item({ matchStatus: "matched", scholarId: null, assignmentStatus: "none" }))).toBe(true);
  });
});

describe("openFields", () => {
  test("reports which pickers to show", () => {
    expect(openFields(item({ matchStatus: "matched", scholarId: "s1", assignmentStatus: "unresolved" })))
      .toEqual({ scholar: false, assignment: true });
    expect(openFields(item({ matchStatus: "unmatched", scholarId: null, assignmentStatus: "none" })))
      .toEqual({ scholar: true, assignment: false });
  });
});

describe("resolveAssignment", () => {
  const A = [
    { id: "a1", scholarIds: ["kai", "lani"] },
    { id: "a2", scholarIds: ["noah"] },
  ];
  test("no active assignments → none", () => {
    expect(resolveAssignment("a1", "kai", [])).toEqual({ assignmentStatus: "none" });
  });
  test("confident guess + scholar enrolled → matched", () => {
    expect(resolveAssignment("a1", "kai", A)).toEqual({ assignmentId: "a1", assignmentStatus: "matched" });
  });
  test("guessed assignment the scholar is NOT in → unresolved", () => {
    expect(resolveAssignment("a2", "kai", A)).toEqual({ assignmentStatus: "unresolved" });
  });
  test("no guess, or unknown scholar, or bogus id → unresolved", () => {
    expect(resolveAssignment(null, "kai", A)).toEqual({ assignmentStatus: "unresolved" });
    expect(resolveAssignment("a1", null, A)).toEqual({ assignmentStatus: "unresolved" });
    expect(resolveAssignment("ghost", "kai", A)).toEqual({ assignmentStatus: "unresolved" });
  });
});

describe("staffOnlyWasChosen", () => {
  test("the default staff-only of an unfiled or old scan is not a choice", () => {
    expect(staffOnlyWasChosen({ familyVisibility: "staff_only" })).toBe(false);
  });
  test("staff-only set with the share button is a choice, with or without an assignment", () => {
    expect(
      staffOnlyWasChosen({
        familyVisibility: "staff_only",
        familyVisibilitySetAt: 1,
      }),
    ).toBe(true);
  });
  test("on an old row, staff-only on an assignment was set by hand", () => {
    expect(
      staffOnlyWasChosen({
        familyVisibility: "staff_only",
        assignmentId: "assignment-1",
      }),
    ).toBe(true);
  });
  test("a shared scan has no staff-only choice to keep", () => {
    expect(
      staffOnlyWasChosen({
        familyVisibility: "attributed_families",
        familyVisibilitySetAt: 1,
        assignmentId: "assignment-1",
      }),
    ).toBe(false);
  });
});

describe("isHandCuratedSource", () => {
  test("captures and talks are curated by hand; scans are not", () => {
    expect(isHandCuratedSource("capture_station")).toBe(true);
    expect(isHandCuratedSource("decibel_meter")).toBe(true);
    expect(isHandCuratedSource("google_drive")).toBe(false);
    expect(isHandCuratedSource("photo")).toBe(false);
  });
});
