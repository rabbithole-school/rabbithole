// The school subject a scanned page belongs to (portfolioItems.subject).
//
// A school's subjects are its class names (`schoolSubjectOptions`,
// lib/classLink.ts), the same list a unit's subject is picked from, so a scan
// filed as "No assignment" groups under the same family-portfolio tile as the
// assignment work beside it ("Math", never a second "Mathematics" tile). The
// intake read picks one; `resolveUnitSubject` maps a near miss to the one
// class it fits, and anything else is no subject.

import { resolveUnitSubject } from "./unitSubject";

/** The prompt block that lists the school's subjects for the intake read.
 *  Empty when the school has no classes: then the read is asked nothing. */
export function subjectListText(subjects: readonly string[]): string {
  if (subjects.length === 0) return "";
  return `\n\nSUBJECTS (the school's classes; use these names for the subject field):\n${subjects
    .map((subject) => `- ${subject}`)
    .join("\n")}`;
}

/**
 * What to store for a subject the model named, against the school's list:
 * the class name it is or fits, else "" (read, no subject). Undefined when the
 * school has no classes, so a later read can still pick one once it does.
 */
export function scanSubjectFrom(
  raw: unknown,
  subjects: readonly string[],
): string | undefined {
  if (subjects.length === 0) return undefined;
  const resolved = resolveUnitSubject(raw, subjects);
  return resolved.kind === "ok" ? resolved.subject : "";
}
