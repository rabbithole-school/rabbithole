import { describe, expect, test } from "vitest";
import {
  BAR_SCALE_FLOOR_MINUTES,
  barFractions,
  barScaleMinutes,
  barSplitLabel,
  daysChartMinutes,
  formatAppTime,
  nextHeldSplits,
  shortDateLabel,
  sinceColumnLabel,
  splitMinutes,
} from "./appTime";

const MIN = 60_000;
// Midday-ish in every US zone, so the calendar day never shifts under the
// machine's local time zone.
const NOW = Date.UTC(2026, 10, 23, 20, 0);
const NOV_12 = Date.UTC(2026, 10, 12, 20, 0);

describe("formatAppTime", () => {
  test("reads like School › Screen time", () => {
    expect(formatAppTime(30_000)).toBe("—");
    expect(formatAppTime(45 * MIN)).toBe("45m");
    expect(formatAppTime(110 * MIN)).toBe("1h 50m");
    expect(formatAppTime(120 * MIN)).toBe("2h");
  });
});

describe("splitMinutes", () => {
  test("rounds each part first so the total is their sum", () => {
    // 59 s building + 74 min 1 s playing: cells read 1m + 1h 14m = 1h 15m.
    expect(
      splitMinutes({ buildingMs: 59_000, playingMs: 74 * MIN + 1_000 }),
    ).toEqual({ building: 1, playing: 74, total: 75 });
  });
});

describe("shortDateLabel / sinceColumnLabel", () => {
  test("drops the year inside the current year", () => {
    expect(shortDateLabel(NOV_12, NOW)).toBe("Nov 12");
    expect(sinceColumnLabel(NOV_12, NOW)).toBe("Since Nov 12");
  });

  test("names the year across a year boundary", () => {
    expect(shortDateLabel(Date.UTC(2025, 11, 30, 20), NOW)).toBe("Dec 30, 2025");
  });

  test("nothing counted yet", () => {
    expect(sinceColumnLabel(null, NOW)).toBe("All time");
  });
});

describe("barScaleMinutes", () => {
  test("never under an hour, so one short app doesn't fill the column", () => {
    expect(barScaleMinutes([])).toBe(BAR_SCALE_FLOOR_MINUTES);
    expect(barScaleMinutes([5, 12])).toBe(60);
  });

  test("the largest loaded total once one passes an hour", () => {
    expect(barScaleMinutes([5, 135, 75])).toBe(135);
  });

  test("ignores anything that isn't a real number", () => {
    expect(barScaleMinutes([Number.NaN, 90, Number.POSITIVE_INFINITY])).toBe(90);
  });
});

describe("barFractions", () => {
  test("each part's share of the shared scale", () => {
    expect(barFractions({ building: 15, playing: 30 }, 60)).toEqual({
      building: 0.25,
      playing: 0.5,
    });
  });

  test("the largest row fills the track exactly", () => {
    const f = barFractions({ building: 45, playing: 90 }, 135);
    expect(f.building + f.playing).toBeCloseTo(1);
  });

  test("never overflows the track", () => {
    expect(barFractions({ building: 50, playing: 50 }, 60)).toEqual({
      building: 50 / 60,
      playing: 1 - 50 / 60,
    });
    expect(barFractions({ building: 90, playing: 10 }, 60)).toEqual({
      building: 1,
      playing: 0,
    });
  });

  test("zero time is an empty track", () => {
    expect(barFractions({ building: 0, playing: 0 }, 60)).toEqual({
      building: 0,
      playing: 0,
    });
    expect(barFractions({ building: 5, playing: 5 }, 0)).toEqual({
      building: 0,
      playing: 0,
    });
  });
});

describe("barSplitLabel", () => {
  test("names both parts with the drawer's numbers", () => {
    expect(barSplitLabel({ building: 1, playing: 74 })).toBe(
      "Building 1m · Playing 1h 14m",
    );
    expect(barSplitLabel({ building: 0, playing: 45 })).toBe(
      "Building — · Playing 45m",
    );
  });
});

describe("daysChartMinutes", () => {
  test("whole minutes per day, building and playing only", () => {
    const rows = daysChartMinutes([
      { dayKey: "2026-11-22", buildingMs: 59_000, playingMs: 74 * MIN + 1_000 },
      { dayKey: "2026-11-23", buildingMs: 0, playingMs: 0 },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].building).toBe(1);
    expect(rows[0].playing).toBe(74);
    expect(rows[1].building + rows[1].playing).toBe(0);
    for (const row of rows) {
      const others = Object.entries(row).filter(
        ([kind]) => kind !== "building" && kind !== "playing",
      );
      expect(others.length).toBeGreaterThan(0);
      expect(others.every(([, minutes]) => minutes === 0)).toBe(true);
    }
  });
});

describe("nextHeldSplits", () => {
  const split = (buildingMs: number, playingMs: number) => ({
    time: { buildingMs, playingMs },
    snapshotUrl: null,
  });
  const empty = (window: "week" | "all" = "week") => ({
    window,
    splits: new Map(),
    missing: new Set<string>(),
  });

  test("takes each landed answer and holds a row that is still loading", () => {
    const first = nextHeldSplits(empty(), "week", {
      a: split(1, 2),
      b: undefined,
    });
    expect(Object.fromEntries(first.splits)).toEqual({
      a: { buildingMs: 1, playingMs: 2 },
    });
    // The hourly tick: a reloading again, b landed. a keeps its last answer.
    const second = nextHeldSplits(first, "week", {
      a: undefined,
      b: split(0, 5),
    });
    expect(Object.fromEntries(second.splits)).toEqual({
      a: { buildingMs: 1, playingMs: 2 },
      b: { buildingMs: 0, playingMs: 5 },
    });
  });

  test("a null answer marks the row missing until a real answer lands", () => {
    const held = nextHeldSplits(empty(), "week", { starter: null, a: split(0, 1) });
    expect([...held.missing]).toEqual(["starter"]);
    // Still null, or reloading: nothing changes.
    expect(nextHeldSplits(held, "week", { starter: null })).toBe(held);
    expect(nextHeldSplits(held, "week", { starter: undefined })).toBe(held);
    // The scholar changed the starter: it is an app now.
    const changed = nextHeldSplits(held, "week", { starter: split(3, 4) });
    expect(changed.missing.size).toBe(0);
    expect(changed.splits.get("starter")).toEqual({ buildingMs: 3, playingMs: 4 });
  });

  test("returns the same object when nothing changed, so it can be stored during render", () => {
    const held = nextHeldSplits(empty(), "week", { a: split(1, 2) });
    expect(nextHeldSplits(held, "week", { a: split(1, 2) })).toBe(held);
    expect(nextHeldSplits(held, "week", { a: undefined })).toBe(held);
    // A failed read holds.
    expect(nextHeldSplits(held, "week", { c: new Error("gone") })).toBe(held);
  });

  test("drops every held split and missing row when the window changes", () => {
    const week = nextHeldSplits(empty(), "week", { a: split(1, 2), b: null });
    const all = nextHeldSplits(week, "all", { a: undefined, b: undefined });
    expect(all.window).toBe("all");
    expect(all.splits.size).toBe(0);
    expect(all.missing.size).toBe(0);
    expect(nextHeldSplits(all, "all", { a: undefined })).toBe(all);
  });
});
