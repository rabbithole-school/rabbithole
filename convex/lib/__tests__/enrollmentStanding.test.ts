import { describe, expect, test } from "vitest";
import {
  countsInStaffRoundup,
  ENROLLMENT_STANDINGS,
  isEnrolledScholar,
  isProgramGuest,
  isVisitor,
} from "../enrollmentStanding";
import { TEST_ACCOUNT_IDS } from "../testAccounts";

describe("enrollment standing", () => {
  test("treats legacy rows as fully enrolled", () => {
    expect(isEnrolledScholar({})).toBe(true);
    expect(isProgramGuest({})).toBe(false);
  });

  test("identifies program guests explicitly", () => {
    const scholar = {
      enrollmentStanding: ENROLLMENT_STANDINGS.PROGRAM_GUEST,
    };
    expect(isProgramGuest(scholar)).toBe(true);
    expect(isEnrolledScholar(scholar)).toBe(false);
    expect(isVisitor(scholar)).toBe(false);
  });

  test("a visitor is neither enrolled nor a program guest", () => {
    const scholar = { enrollmentStanding: ENROLLMENT_STANDINGS.VISITOR };
    expect(isVisitor(scholar)).toBe(true);
    expect(isEnrolledScholar(scholar)).toBe(false);
    expect(isProgramGuest(scholar)).toBe(false);
  });

  test("an explicit enrolled mark is enrolled", () => {
    const scholar = { enrollmentStanding: ENROLLMENT_STANDINGS.ENROLLED };
    expect(isEnrolledScholar(scholar)).toBe(true);
    expect(isVisitor(scholar)).toBe(false);
  });
});

describe("countsInStaffRoundup", () => {
  test("an enrolled, current scholar counts, including a legacy unset row", () => {
    expect(countsInStaffRoundup({ _id: "scholar-a" })).toBe(true);
    expect(
      countsInStaffRoundup({
        _id: "scholar-e",
        enrollmentStanding: ENROLLMENT_STANDINGS.ENROLLED,
      }),
    ).toBe(true);
  });

  test("a guest, a visitor, a withdrawn scholar, the test account and a missing row do not", () => {
    expect(
      countsInStaffRoundup({
        _id: "scholar-b",
        enrollmentStanding: ENROLLMENT_STANDINGS.PROGRAM_GUEST,
      }),
    ).toBe(false);
    expect(
      countsInStaffRoundup({ _id: "scholar-c", withdrawnOn: "2026-11-14" }),
    ).toBe(false);
    const testAccounts = TEST_ACCOUNT_IDS as Set<string>;
    testAccounts.add("scholar-d");
    try {
      expect(countsInStaffRoundup({ _id: "scholar-d" })).toBe(false);
    } finally {
      testAccounts.delete("scholar-d");
    }
    expect(
      countsInStaffRoundup({
        _id: "scholar-f",
        enrollmentStanding: ENROLLMENT_STANDINGS.VISITOR,
      }),
    ).toBe(false);
    expect(countsInStaffRoundup(null)).toBe(false);
    expect(countsInStaffRoundup(undefined)).toBe(false);
  });
});
