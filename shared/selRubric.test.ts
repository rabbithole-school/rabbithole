import { describe, expect, test } from "vitest";
import {
  SEL_AREAS,
  SEL_LEVELS,
  selLevelOf,
  selRatingLines,
  withSelRating,
} from "./selRubric";

describe("SEL rubric", () => {
  test("each score sits in its level; the odd number is the one newly at it", () => {
    expect(selLevelOf(1)).toMatchObject({ index: 0, early: true });
    expect(selLevelOf(2)).toMatchObject({ index: 0, early: false });
    expect(selLevelOf(7).level.name).toBe("Proficient");
    expect(selLevelOf(7).early).toBe(true);
    expect(selLevelOf(10)).toMatchObject({ index: 4, early: false });
    for (const area of SEL_AREAS) expect(area.exemplars).toHaveLength(SEL_LEVELS.length);
  });

  test("an area's rating and moment change independently, clear separately, and an empty area is dropped", () => {
    let r = withSelRating([], "relationship_skills", { rating: 4 });
    r = withSelRating(r, "self_awareness", { moment: "  Asked for a break before the test  " });
    // Kept in rubric order, the moment trimmed.
    expect(r).toEqual([
      { area: "self_awareness", moment: "Asked for a break before the test" },
      { area: "relationship_skills", rating: 4 },
    ]);
    r = withSelRating(r, "relationship_skills", { moment: "Split the robot roles" });
    expect(r[1]).toEqual({ area: "relationship_skills", rating: 4, moment: "Split the robot roles" });
    r = withSelRating(r, "relationship_skills", { rating: null });
    expect(r[1]).toEqual({ area: "relationship_skills", moment: "Split the robot roles" });
    r = withSelRating(r, "relationship_skills", { moment: "" });
    expect(r.map((e) => e.area)).toEqual(["self_awareness"]);
  });

  test("the drafter reads the rubric's words, strongest first, and never a number or a level's name", () => {
    const { rated, notSeen } = selRatingLines([
      { area: "self_management", rating: 3 },
      { area: "learning_dispositions_agency", rating: 8, moment: "Built a second version on her own" },
      { area: "social_awareness", rating: "not_seen" },
      { area: "relationship_skills", moment: "A moment with no rating yet" },
    ]);
    expect(rated).toHaveLength(2);
    expect(rated[0]).toMatch(/^Learning dispositions and agency .*secure at this level\./);
    expect(rated[0]).toContain("uses feedback to improve work");
    expect(rated[0]).toContain('The teacher\'s example: "Built a second version on her own"');
    expect(rated[1]).toMatch(/^Self-management .*newly at this level\./);
    expect(rated[1]).toContain("No example from the teacher yet.");
    for (const line of rated) {
      expect(line).not.toMatch(/\d/);
      // "Demonstrating" is also a verb in the rubric's own words ("Demonstrating curiosity").
      for (const level of SEL_LEVELS.filter((l) => l.name !== "Demonstrating")) expect(line).not.toContain(level.name);
    }
    expect(notSeen).toEqual(["Social awareness"]);
  });
});
