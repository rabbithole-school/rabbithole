/**
 * The subjects inside the staff nav's Skills tab. The tab is one nav item
 * (key `math-skills`); each subject is its own page with its own route, and a
 * subject switch in each page's header moves between them.
 *
 * Pure so the nav (which route lights Skills), the dashboard layout's role
 * guard, and the switch's links all read the same list.
 */
import { isTeacherRole, type Role } from "@/convex/lib/roles";
import { withInstitutionScope } from "@/lib/institutionLinks";

export const SKILLS_SUBJECTS = [
  { key: "math", label: "Math", segment: "math-skills" },
  // The reading and writing class matrix reads through a teacherQuery, so
  // curriculum designers (who can open Math's Content lens) don't get it.
  { key: "reading-writing", label: "Reading & writing", segment: "reading-writing" },
  // NGSS expectations by band (convex/scienceStandards.ts), also a teacherQuery.
  { key: "science", label: "Science", segment: "science" },
] as const;

export type SkillsSubject = (typeof SKILLS_SUBJECTS)[number]["key"];

/** Which subjects a staff role may open. Math follows the Skills tab's own
 *  role gate (`teacherNavKeysForRole`), so it is always listed here. */
export function skillsSubjectsForRole(role: Role | string | undefined | null): SkillsSubject[] {
  return SKILLS_SUBJECTS.filter(
    (subject) => subject.key === "math" || isTeacherRole(role as Role | undefined),
  ).map((subject) => subject.key);
}

export function skillsSubjectHrefPath(subject: SkillsSubject): string {
  const entry = SKILLS_SUBJECTS.find((s) => s.key === subject);
  return `/teacher/${entry?.segment ?? "math-skills"}`;
}

/** The subject a `/teacher/<segment>/…` pathname belongs to, if any. */
export function skillsSubjectFromPathname(pathname: string): SkillsSubject | undefined {
  const segment = pathname.split("/")[2];
  return SKILLS_SUBJECTS.find((s) => s.segment === segment)?.key;
}

/** URL params every subject page reads the same way: the group scope and the
 *  focused scholar (`useStudioScholarScope`), and the matrix colour lens
 *  (`colorBy`, components/skills/levelColoring.tsx). The institution lens
 *  (`inst`) is carried separately through `withInstitutionScope`. Everything
 *  else (domain, studio lens, node, view…) belongs to one subject and is dropped. */
const SHARED_SCOPE_PARAMS = ["scope", "scholar", "colorBy"] as const;

/** The link to `subject`, carrying the current scholar scope and institution
 *  lens so the same group stays selected across the switch. `has`, not a
 *  truthiness check, for `scope`: a bare `?scope=` means "all scholars, and I
 *  mean it" and must not let the destination apply its default group. */
export function skillsSubjectHref(
  subject: SkillsSubject,
  currentSearch: string | URLSearchParams,
): string {
  const current = new URLSearchParams(currentSearch);
  const next = new URLSearchParams();
  for (const key of SHARED_SCOPE_PARAMS) {
    const value = current.get(key);
    if (value === null) continue;
    if (key === "scholar" && value === "") continue;
    next.set(key, value);
  }
  const qs = next.toString();
  return withInstitutionScope(
    `${skillsSubjectHrefPath(subject)}${qs ? `?${qs}` : ""}`,
    current.get("inst"),
  );
}
