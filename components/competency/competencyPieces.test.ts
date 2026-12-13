import { describe, expect, it } from "vitest";
import type { CompetencyPiece } from "@/convex/competencyScores";
import { pieceHref, pieceLines, shortDate, titleEndsWithDay } from "./competencyDisplay";

// Midday local time, so the day never shifts with the test machine's zone.
const NOV_23 = new Date(2026, 10, 23, 12).getTime();
const NOV_6 = new Date(2026, 10, 6, 12).getTime();

const piece = (over: Partial<CompetencyPiece>): CompetencyPiece => ({
  kind: "writing",
  refId: "a1",
  title: "Explorer's journal",
  date: NOV_6,
  link: null,
  ...over,
});

describe("titleEndsWithDay", () => {
  it("sees the same day at the end of a title, with or without the year", () => {
    expect(titleEndsWithDay("Talk practice · Nov 23, 2026", NOV_23)).toBe(true);
    expect(titleEndsWithDay("Talk practice · Nov 23", NOV_23)).toBe(true);
    expect(titleEndsWithDay("Talk practice · November 23, 2026", NOV_23)).toBe(true);
  });

  it("ignores another day, a day mid-title, and a longer number", () => {
    expect(titleEndsWithDay("Talk practice · Nov 22, 2026", NOV_23)).toBe(false);
    expect(titleEndsWithDay("Nov 23 field trip notes", NOV_23)).toBe(false);
    expect(titleEndsWithDay("Talk practice · Nov 6", new Date(2026, 10, 16, 12).getTime())).toBe(false);
  });
});

describe("pieceLines", () => {
  it("drops the date a title already carries and keeps it otherwise", () => {
    const [dated, plain] = pieceLines([
      piece({ refId: "t1", kind: "scan", title: "Talk practice · Nov 23, 2026", date: NOV_23 }),
      piece({ refId: "t2" }),
    ]);
    expect(dated).toMatchObject({ kindLabel: "scan", dateText: null });
    expect(plain).toMatchObject({ kindLabel: "writing box", dateText: shortDate(NOV_6) });
  });

  it("tells two pieces of one activity apart by kind", () => {
    const lines = pieceLines([
      piece({ refId: "a1", kind: "writing" }),
      piece({ refId: "s1", kind: "answers" }),
      piece({ refId: "d1", kind: "submitted" }),
    ]);
    expect(lines.map((l) => l.kindLabel)).toEqual(["writing box", "answers to the tutor", "submitted text"]);
  });

  it("shows lines that read exactly alike once, keeping a link", () => {
    const link = { type: "session", sessionId: "s9" } as unknown as CompetencyPiece["link"];
    const lines = pieceLines([piece({ refId: "a1" }), piece({ refId: "a2", link })]);
    expect(lines).toHaveLength(1);
    expect(lines[0].link).toEqual(link);
  });

  it("takes a family's pieces (no ref, no link): unique keys, de-duplicated, never linked", () => {
    const family = [
      { kind: "writing" as const, title: "Explorer's journal", date: NOV_6 },
      { kind: "writing" as const, title: "Explorer's journal", date: NOV_6 },
      { kind: "scan" as const, title: "Talk practice · Nov 23, 2026", date: NOV_23 },
    ];
    const lines = pieceLines(family);
    expect(lines.map((l) => [l.title, l.kindLabel, l.dateText, l.link])).toEqual([
      ["Explorer's journal", "writing box", shortDate(NOV_6), null],
      ["Talk practice · Nov 23, 2026", "scan", null, null],
    ]);
    expect(new Set(lines.map((l) => l.key)).size).toBe(lines.length);
  });
});

describe("pieceHref", () => {
  const scholar = { scholarId: "u1", scholarSlug: "kai_kahale" };

  it("opens a session as staff read it", () => {
    const link = { type: "session", sessionId: "s1" } as unknown as CompetencyPiece["link"];
    expect(pieceHref(link, scholar)).toBe("/scholar/s1?remote=u1");
  });

  it("opens a scan's Portfolio, keeping the school scope", () => {
    const link = { type: "portfolio", itemId: "p1" } as unknown as CompetencyPiece["link"];
    expect(pieceHref(link, scholar)).toBe("/teacher/scholars/kai_kahale/portfolio");
    expect(pieceHref(link, scholar, "moli")).toBe("/teacher/scholars/kai_kahale/portfolio?inst=moli");
  });

  it("is null when the source is gone", () => {
    expect(pieceHref(null, scholar)).toBeNull();
  });
});
