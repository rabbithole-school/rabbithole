import { describe, expect, test } from "vitest";
import {
  skillsSubjectFromPathname,
  skillsSubjectHref,
  skillsSubjectsForRole,
} from "./skillsSubjects";

describe("Skills subjects", () => {
  test("reading and writing and science are offered only to teacher roles", () => {
    for (const role of ["teacher", "school_admin", "platform_admin"]) {
      expect(skillsSubjectsForRole(role)).toEqual(["math", "reading-writing", "science"]);
    }
    for (const role of ["curriculum_designer", "staff", undefined]) {
      expect(skillsSubjectsForRole(role)).toEqual(["math"]);
    }
  });

  test("maps each subject route back to its subject", () => {
    expect(skillsSubjectFromPathname("/teacher/math-skills")).toBe("math");
    expect(skillsSubjectFromPathname("/teacher/reading-writing")).toBe("reading-writing");
    expect(skillsSubjectFromPathname("/teacher/science")).toBe("science");
    expect(skillsSubjectFromPathname("/teacher/quests")).toBeUndefined();
  });

  test("carries the scholar scope and institution, drops math-only params", () => {
    const href = skillsSubjectHref(
      "reading-writing",
      "inst=moli&domain=fractions&lens=mastery&node=abc&view=questions&scope=group-1&scholar=avery-stone",
    );
    const url = new URL(href, "https://x.test");
    expect(url.pathname).toBe("/teacher/reading-writing");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      scope: "group-1",
      scholar: "avery-stone",
      inst: "moli",
    });
  });

  test("carries the colour lens, so Pace stays on across subjects", () => {
    expect(skillsSubjectHref("science", "colorBy=pace&domain=fractions")).toBe("/teacher/science?colorBy=pace");
  });

  test("keeps an explicit all-scholars scope and drops an empty scholar", () => {
    expect(skillsSubjectHref("math", "scope=&scholar=")).toBe("/teacher/math-skills?scope=");
    expect(skillsSubjectHref("math", "")).toBe("/teacher/math-skills");
  });
});
