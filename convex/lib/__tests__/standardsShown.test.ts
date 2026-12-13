import { describe, expect, test } from "vitest";
import {
  mathStandards,
  collectStandards,
  gradesToShow,
  skillsBeyondStandards,
  standardCode,
  type StandardsNode,
} from "../practice/standardsShown";
import { FLUENT_REPS } from "../practice/scheduler";
import type { MasteryRowForGrade } from "../practice/frontierGrade";

const daily = (skillKey: string): MasteryRowForGrade => ({
  skillKey,
  repetition: FLUENT_REPS,
  source: "practice",
});
const placed = (skillKey: string): MasteryRowForGrade => ({
  skillKey,
  repetition: FLUENT_REPS,
  source: "placement",
});
const started = (skillKey: string): MasteryRowForGrade => ({
  skillKey,
  repetition: 1,
  source: "practice",
});

const node = (nodeKey: string, grade: string, ...codes: string[]): StandardsNode => ({
  nodeKey,
  grade,
  standardCodes: codes.map((code) => ({ framework: "CCSS", code })),
});

describe("standardCode", () => {
  test("drops the cluster letter the way the standards table writes codes", () => {
    expect(standardCode("K.CC.A.1")).toBe("K.CC.1");
    expect(standardCode("3.NF.A.3d")).toBe("3.NF.3d");
    expect(standardCode("3.G.A.2")).toBe("3.G.2");
    expect(standardCode("A-CED.A.1")).toBe("A-CED.1");
    expect(standardCode("4.OA.3")).toBe("4.OA.3");
  });
});

describe("which standards are shown", () => {
  const catalog = new Map<string, StandardsNode[]>([
    [
      "fractions",
      [
        node("equiv_a", "3", "3.NF.A.3a"),
        node("equiv_b", "3", "3.NF.A.3a"),
        node("compare", "3", "3.NF.A.3d"),
        node("unit_frac", "3", "3.NF.A.1"),
        node("add_like", "4", "4.NF.B.3"),
        node("ungraded", "", "3.NF.A.2"),
      ],
    ],
    ["whole-numbers", [node("mult_facts", "3", "3.OA.C.7"), node("frac_on_line", "3", "3.NF.A.2")]],
  ]);

  const result = (rows: MasteryRowForGrade[]) =>
    mathStandards(3.4, collectStandards(catalog, rows));

  test("shown only when every skill tagged with it is credited", () => {
    const [grade3] = result([daily("equiv_a"), daily("compare"), started("unit_frac")]);
    const byCode = Object.fromEntries(grade3.standards.map((s) => [s.code, s]));
    // One of its two skills is uncredited.
    expect(byCode["3.NF.3a"]).toEqual({ code: "3.NF.3a", shown: false, shownBy: null });
    expect(byCode["3.NF.3d"]).toEqual({ code: "3.NF.3d", shown: true, shownBy: "daily_work" });
    // Repetition below fluency gives no credit.
    expect(byCode["3.NF.1"].shown).toBe(false);
    expect(grade3).toMatchObject({ grade: "3", shown: 1, shownInDailyWork: 1 });
  });

  test("placement credit counts as shown, marked as the check-in", () => {
    const [grade3] = result([daily("equiv_a"), placed("equiv_b")]);
    const st = grade3.standards.find((s) => s.code === "3.NF.3a")!;
    expect(st).toEqual({ code: "3.NF.3a", shown: true, shownBy: "check_in" });
    expect(grade3).toMatchObject({ shown: 1, shownInDailyWork: 0 });
  });

  test("standards pool across areas; one tagged in two areas is judged on all its skills", () => {
    const rows = [daily("frac_on_line")];
    const [grade3] = mathStandards(3.2, collectStandards(catalog, rows));
    // 3.NF.2's only GRADED skill sits in whole-numbers (the ungraded node is
    // left out), so it is shown, alongside the whole-number 3.OA.7.
    expect(grade3.standards.find((s) => s.code === "3.NF.2")).toMatchObject({ shown: true });
    expect(grade3.standards.map((s) => s.code)).toContain("3.OA.7");
  });

  test("every grade up to the one being worked in, newest first", () => {
    expect(result([]).map((g) => g.grade)).toEqual(["3"]);
    expect(mathStandards(4.1, collectStandards(catalog, [])).map((g) => g.grade)).toEqual(["4", "3"]);
  });
});

describe("gradesToShow", () => {
  test("every grade with standards up to the one in progress, newest first", () => {
    expect(gradesToShow(3.4, [0, 1, 2, 3, 4, 5])).toEqual([3, 2, 1, 0]);
    expect(gradesToShow(0.6, [0, 1, 2])).toEqual([0]);
  });
  test("a level past the area's last grade stands on its highest grade", () => {
    expect(gradesToShow(5.0, [2, 3, 4])).toEqual([4, 3, 2]);
  });
  test("standards only above the grade being worked in show nothing", () => {
    expect(gradesToShow(4.8, [6, 7])).toEqual([]);
  });
  test("nothing tagged, nothing shown", () => {
    expect(gradesToShow(3, [])).toEqual([]);
  });
});

describe("skillsBeyondStandards", () => {
  const labelled = (nodeKey: string, grade: string, label: string, ...codes: string[]): StandardsNode => ({
    ...node(nodeKey, grade, ...codes),
    label,
  });
  const catalog = new Map<string, StandardsNode[]>([
    [
      "fractions",
      [
        labelled("tagged", "3", "Equivalent fractions", "3.NF.A.3a"),
        labelled("egypt", "4", "Egyptian fractions"),
        labelled("unit_sum", "3", "Sums of unit fractions"),
        labelled("not_yet", "3", "Not yet credited"),
        labelled("ungraded", "", "Ungraded skill"),
      ],
    ],
    ["whole-numbers", [labelled("tagged_too", "3", "Facts", "3.OA.C.7")]],
  ]);

  test("credited, graded skills with no Common Core code, by area and grade", () => {
    const out = skillsBeyondStandards(catalog, [
      daily("tagged"),
      daily("egypt"),
      placed("unit_sum"),
      started("not_yet"),
      daily("ungraded"),
      daily("tagged_too"),
    ]);
    expect(out).toEqual([
      {
        domain: "fractions",
        skills: [
          { nodeKey: "unit_sum", label: "Sums of unit fractions", gradeRank: 3, shownBy: "check_in" },
          { nodeKey: "egypt", label: "Egyptian fractions", gradeRank: 4, shownBy: "daily_work" },
        ],
      },
    ]);
  });
});
