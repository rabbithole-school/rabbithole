import { isTestAccount } from "./testAccounts";

export const ENROLLMENT_STANDINGS = {
  ENROLLED: "enrolled",
  PROGRAM_GUEST: "program_guest",
  /**
   * A child who is visiting, not enrolled: an applicant's discovery visit.
   * They sit in a regular class group for the day and keep everything that
   * day needs (sign-in, their class's work, a BunnyPad, the teacher's
   * Scholars tab), but they are not counted as one of the school's scholars:
   * staff roundups, weekly write-ups, Math skills, Rounds, the form and
   * health dashboards and family sharing leave them out.
   */
  VISITOR: "visitor",
} as const;

export type EnrollmentStanding =
  (typeof ENROLLMENT_STANDINGS)[keyof typeof ENROLLMENT_STANDINGS];

type ScholarStanding = {
  enrollmentStanding?: EnrollmentStanding | null;
};

/** Legacy scholar rows are full enrollments until explicitly marked otherwise. */
export function isProgramGuest(
  scholar: ScholarStanding | null | undefined,
): boolean {
  return (
    scholar?.enrollmentStanding === ENROLLMENT_STANDINGS.PROGRAM_GUEST
  );
}

/** A visiting child (see `ENROLLMENT_STANDINGS.VISITOR`). */
export function isVisitor(scholar: ScholarStanding | null | undefined): boolean {
  return scholar?.enrollmentStanding === ENROLLMENT_STANDINGS.VISITOR;
}

/**
 * A full enrollment: marked "enrolled", or unset (legacy rows). Program
 * guests and visitors are not.
 *
 * Use this where the question is "is this one of the school's enrolled
 * scholars" (write-ups, Math skills, mentoring, the planning board). Roster
 * filters whose job is to hide Extended Education until a caller opts in ask
 * `!isProgramGuest` instead, because a visitor sits in a regular class and
 * the class roster should show them.
 */
export function isEnrolledScholar(scholar: ScholarStanding): boolean {
  return (
    (scholar.enrollmentStanding ?? ENROLLMENT_STANDINGS.ENROLLED) ===
    ENROLLMENT_STANDINGS.ENROLLED
  );
}

/**
 * A withdrawn scholar has left the school (`users.withdrawnOn` is set). Their
 * history stays; they just stop counting as a current scholar. Separate from
 * enrollment standing on purpose: an enrolled scholar or a program guest can
 * each withdraw, and undoing a withdrawal restores whichever they were.
 */
export function isWithdrawn(
  scholar: { withdrawnOn?: string } | null | undefined,
): boolean {
  return scholar?.withdrawnOn !== undefined;
}

/** The plain "is this child at the school now" test for current-scholar lists. */
export function isCurrentScholar(
  scholar: { withdrawnOn?: string } | null | undefined,
): boolean {
  return !!scholar && !isWithdrawn(scholar);
}

/**
 * Whether a staff roundup may name this scholar: an enrolled scholar (not an
 * Extended Education guest or a visitor) who is still at the school (not
 * withdrawn) and is a real child (not the school's test account). This is the
 * one rule for every Slack post that lists or alerts on scholars by name: the
 * end-of-day builds and screen-time posts, the day's wonders, activity
 * updates, and the weekly write-ups and Math skills posts.
 * The admissions planning board uses it too, for the scholars it counts as
 * next year's returning seats.
 *
 * A visitor sits in a regular class group for the day, so without this a
 * class roundup would name them as one of the class.
 *
 * Not for the marketing lane's photo-consent list
 * (`marketingMediaRelease.scholarsWithoutPublicRelease`): that list names
 * children who have no public media release, which includes guests and
 * visitors.
 */
export function countsInStaffRoundup(
  scholar:
    | {
        _id: string;
        enrollmentStanding?: EnrollmentStanding | null;
        withdrawnOn?: string;
      }
    | null
    | undefined,
): boolean {
  return (
    !!scholar &&
    isEnrolledScholar(scholar) &&
    !isWithdrawn(scholar) &&
    !isTestAccount(scholar._id)
  );
}
