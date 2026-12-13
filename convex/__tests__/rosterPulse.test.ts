import { describe, expect, test } from "vitest";
import { latestObserverReads, type ObserverReadRow } from "../lib/rosterPulse";

// ─── Pure helper: latestObserverReads ───────────────────────────────────────

let seq = 0;
/** One analysis row for `scholarId`; `createdAt` orders rows within a scholar. */
function row(
  scholarId: string,
  fields: Partial<ObserverReadRow> = {},
): ObserverReadRow {
  return {
    scholarId,
    sessionId: fields.sessionId ?? `sess-${scholarId}`,
    createdAt: fields.createdAt ?? ++seq,
    summary: fields.summary,
  };
}

function byScholar(rows: ObserverReadRow[]) {
  return Object.fromEntries(
    latestObserverReads(rows).map((read) => [read.scholarId, read]),
  );
}

describe("latestObserverReads", () => {
  test("empty input → no reads", () => {
    expect(latestObserverReads([])).toEqual([]);
  });

  test("one read per scholar, rows in any order", () => {
    const reads = byScholar([
      row("a", { createdAt: 30, summary: "Third." }),
      row("a", { createdAt: 10, summary: "First." }),
      row("b", { createdAt: 5, summary: "Only." }),
      row("a", { createdAt: 20, summary: "Second." }),
    ]);
    expect(Object.keys(reads).sort()).toEqual(["a", "b"]);
    expect(reads.a.latestSummary).toBe("Third.");
    expect(reads.a.latestSummaryAt).toBe(30);
    expect(reads.b.latestSummary).toBe("Only.");
  });

  test("carries the newest NON-EMPTY summary, aged by its own row", () => {
    const reads = byScholar([
      row("a", { createdAt: 1, summary: "Warmed up on fractions." }),
      row("a", { createdAt: 2, summary: "   " }),
      row("a", { createdAt: 3, summary: "Drifted off task near the end." }),
      row("a", { createdAt: 4 }),
    ]);
    // Row 4 has no summary, so the read falls back to row 3 — and its age is
    // row 3's timestamp, so a fresh summary-less analysis can't pass an old
    // summary off as current.
    expect(reads.a.latestSummary).toBe("Drifted off task near the end.");
    expect(reads.a.latestSummaryAt).toBe(3);
  });

  test("trims the summary", () => {
    const reads = byScholar([row("a", { summary: "  Built a level.  " })]);
    expect(reads.a.latestSummary).toBe("Built a level.");
  });

  test("on equal timestamps the later row wins", () => {
    const reads = byScholar([
      row("a", { createdAt: 7, summary: "Earlier insert." }),
      row("a", { createdAt: 7, summary: "Later insert." }),
    ]);
    expect(reads.a.latestSummary).toBe("Later insert.");
  });

  test("no summary anywhere → null summary, still counted", () => {
    const reads = byScholar([row("a"), row("a", { summary: null })]);
    expect(reads.a.latestSummary).toBeNull();
    expect(reads.a.latestSummaryAt).toBeNull();
    expect(reads.a.analyzedSessions).toBe(1);
  });

  test("counts distinct analyzed sessions", () => {
    const reads = byScholar([
      row("a", { sessionId: "s1" }),
      row("a", { sessionId: "s1" }),
      row("a", { sessionId: "s2" }),
    ]);
    expect(reads.a.analyzedSessions).toBe(2);
  });

  test("carries no score, trend or attention level", () => {
    const [read] = latestObserverReads([row("a", { summary: "Fine." })]);
    expect(Object.keys(read).sort()).toEqual([
      "analyzedSessions",
      "latestSummary",
      "latestSummaryAt",
      "scholarId",
    ]);
  });
});
