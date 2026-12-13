import { describe, expect, test } from "vitest";
import {
  byKindThenNewest,
  masteryMomentKind,
  MOMENT_KIND_ORDER,
  type MomentKind,
} from "../momentKind";

describe("masteryMomentKind", () => {
  test("a flagged misconception reads as a misconception at any level", () => {
    expect(
      masteryMomentKind({ masteryLevel: 5, evidenceType: "misconception_signal" }),
    ).toBe("misconception");
  });

  test("level 4 and above is a breakthrough; below is mastery", () => {
    expect(
      masteryMomentKind({ masteryLevel: 4, evidenceType: "direct_demonstration" }),
    ).toBe("breakthrough");
    expect(
      masteryMomentKind({ masteryLevel: 3, evidenceType: "direct_demonstration" }),
    ).toBe("mastery");
  });
});

describe("byKindThenNewest", () => {
  test("orders by kind first, whatever the age", () => {
    const moments: { kind: MomentKind; at: number }[] = [
      { kind: "mastery", at: 500 },
      { kind: "signal", at: 400 },
      { kind: "breakthrough", at: 300 },
      { kind: "insight", at: 200 },
      { kind: "misconception", at: 100 },
    ];
    expect(moments.sort(byKindThenNewest).map((m) => m.kind)).toEqual([
      ...MOMENT_KIND_ORDER,
    ]);
  });

  test("within a kind, the newest comes first", () => {
    const moments = [
      { kind: "signal" as const, at: 100 },
      { kind: "signal" as const, at: 300 },
      { kind: "signal" as const, at: 200 },
    ];
    expect(moments.sort(byKindThenNewest).map((m) => m.at)).toEqual([300, 200, 100]);
  });
});
