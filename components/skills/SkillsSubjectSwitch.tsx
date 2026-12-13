"use client";

/**
 * The subject switch at the left of each Skills page's header (Math ·
 * Reading & writing). Each subject is its own route, so this is a link-mode
 * `ViewToggle` — the same control the Math studio uses for its Mastery /
 * Content / Manipulatives lens, so the two read as related. (`PaneTabs` is an
 * Ark tablist with in-page panels and has no link mode.)
 *
 * Renders nothing for a role that can open only one subject.
 */
import { useRouter, useSearchParams } from "next/navigation";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { ViewToggle } from "@/components/ui/ViewToggle";
import {
  SKILLS_SUBJECTS,
  skillsSubjectHref,
  skillsSubjectsForRole,
  type SkillsSubject,
} from "@/components/skills/skillsSubjects";

export function SkillsSubjectSwitch({ current }: { current: SkillsSubject }) {
  const router = useRouter();
  const params = useSearchParams();
  const { user } = useCurrentUser();
  const allowed = skillsSubjectsForRole(user?.role);
  if (allowed.length < 2) return null;
  const search = params.toString();
  return (
    <ViewToggle
      items={SKILLS_SUBJECTS.filter((s) => allowed.includes(s.key)).map((s) => ({
        value: s.key,
        label: s.label,
      }))}
      value={current}
      hrefFor={(subject) => skillsSubjectHref(subject, search)}
      onChange={(subject) => {
        if (subject === current) return;
        router.push(skillsSubjectHref(subject, search));
      }}
      ariaLabel="Subject"
      testId="skills-subject"
    />
  );
}
