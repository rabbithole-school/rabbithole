import { describe, expect, it } from "vitest";
import type { MasteryState } from "@/shared/treeMapLayout";
import { mathGapSkills, mathGapsAideSeed, mathGapsCaption } from "./mathGapsAide";

const node = (nodeKey: string, grade: string | null) => ({ nodeKey, label: `Skill ${nodeKey}`, grade });
const nodes = [
  node("a2", "2"),
  node("a3", "3"),
  node("b3", "3"),
  node("a4", "4"),
  node("untagged", null),
];
const states =
  (map: Record<string, MasteryState>) =>
  (key: string): MasteryState | undefined =>
    map[key];

describe("mathGapSkills", () => {
  it("names the scholar's own grade's skills not shown yet", () => {
    const gap = mathGapSkills("3", nodes, states({ a3: "fluent", b3: "frontier" }));
    expect(gap?.grade).toBe(3);
    expect(gap?.gaps.map((n) => n.nodeKey)).toEqual(["b3"]);
  });

  it("counts struggling and never-reached skills as gaps, placed ones as shown", () => {
    const gap = mathGapSkills("3", nodes, states({ a3: "struggling", b3: "placed" }));
    expect(gap?.gaps.map((n) => n.nodeKey)).toEqual(["a3"]);
  });

  it("moves to the next grade up once their own is all shown, never down", () => {
    const gap = mathGapSkills("3", nodes, states({ a3: "overlearned", b3: "fluent" }));
    expect(gap?.grade).toBe(4);
    expect(gap?.gaps.map((n) => n.nodeKey)).toEqual(["a4"]);
  });

  it("takes the lowest grade with something left without a grade on file", () => {
    expect(mathGapSkills(null, nodes, states({}))?.grade).toBe(2);
    expect(mathGapSkills("K", nodes, states({}))?.grade).toBe(2);
  });

  it("is null when everything from their grade up is shown", () => {
    expect(mathGapSkills("4", nodes, states({ a4: "fluent" }))).toBeNull();
  });
});

describe("mathGapsAideSeed", () => {
  it("lists the skills and asks for an activity", () => {
    expect(
      mathGapsAideSeed({
        scholarName: "Hoku Makani",
        gradeLevel: "3",
        domainLabel: "Fractions",
        grade: 4,
        gaps: [{ label: "Add fractions" }, { label: "Compare fractions" }],
      }),
    ).toBe(
      "Hoku Makani (grade 3) hasn't shown these grade 4 fractions skills yet:\n" +
        "Add fractions\nCompare fractions\n" +
        "Help me design a short activity that would let them show some of these, and tell me which other scholars in the class it could cover.",
    );
  });

  it("names the rest after eight, and leaves out a missing grade", () => {
    const gaps = Array.from({ length: 10 }, (_, i) => ({ label: `S${i + 1}` }));
    const seed = mathGapsAideSeed({ scholarName: "Hoku Makani", gradeLevel: null, domainLabel: "Geometry", grade: 2, gaps });
    expect(seed).toContain("Hoku Makani hasn't shown these grade 2 geometry skills yet:");
    expect(seed).toContain("S8\nAnd 2 more: S9, S10.");
  });

  it("is null with nothing to ask about", () => {
    expect(mathGapsAideSeed({ scholarName: "Hoku Makani", gradeLevel: "3", domainLabel: "Geometry", grade: 3, gaps: [] })).toBeNull();
  });
});

describe("mathGapsCaption", () => {
  it("counts the skills", () => {
    expect(mathGapsCaption(3, 1)).toBe("For the 1 grade 3 skill not shown yet.");
    expect(mathGapsCaption(0, 4)).toBe("For the 4 kindergarten skills not shown yet.");
  });
});
