/**
 * The observer's latest read of each scholar, for teacher surfaces: the reason
 * line on Today's "Needs a look" lane and the observer line on the Rounds
 * board.
 *
 * Until Dec 2026 this file also built the roster "pulse": an engagement
 * sparkline, a trend arrow and a concern/nudge/ok attention level. They retired
 * with the observer's engagement score, because one free-text concern flag was
 * enough to mark a scholar "concern". What stays is the observer's own sentence
 * about the session (`analyses.summary`).
 *
 * Teacher-facing only: `scholarId` is a dimension here, so nothing built from
 * this may reach a scholar or parent.
 *
 * Pure (no `ctx`), so it is unit-tested directly — see
 * convex/__tests__/rosterPulse.test.ts.
 */

/** One observer analysis, joined with the owning scholar and session. */
export interface ObserverReadRow {
  scholarId: string;
  sessionId: string;
  createdAt: number; // ms epoch — `analyses._creationTime`
  /** Observer's sentence-level read of the session (`analyses.summary`). */
  summary?: string | null;
}

export interface ObserverRead {
  scholarId: string;
  /** The newest non-empty `analyses.summary` in the window. */
  latestSummary: string | null;
  /**
   * When `latestSummary` was written. The newest analysis can carry an empty
   * summary, leaving `latestSummary` on an older row, so age the summary by
   * this and never by the newest analysis.
   */
  latestSummaryAt: number | null;
  /** Distinct sessions with an analysis in the window. */
  analyzedSessions: number;
}

/**
 * Fold analysis rows into one read per scholar. Rows may arrive in any order
 * and span many scholars and sessions; only scholars with at least one row
 * appear. On equal timestamps the later row in the input wins, matching the
 * insertion order of `_creationTime`.
 */
export function latestObserverReads(rows: ObserverReadRow[]): ObserverRead[] {
  const byScholar = new Map<
    string,
    { read: ObserverRead; sessions: Set<string> }
  >();
  for (const row of rows) {
    let entry = byScholar.get(row.scholarId);
    if (!entry) {
      entry = {
        read: {
          scholarId: row.scholarId,
          latestSummary: null,
          latestSummaryAt: null,
          analyzedSessions: 0,
        },
        sessions: new Set(),
      };
      byScholar.set(row.scholarId, entry);
    }
    entry.sessions.add(row.sessionId);
    const summary = row.summary?.trim();
    if (
      summary &&
      (entry.read.latestSummaryAt == null ||
        row.createdAt >= entry.read.latestSummaryAt)
    ) {
      entry.read.latestSummary = summary;
      entry.read.latestSummaryAt = row.createdAt;
    }
  }
  return [...byScholar.values()].map(({ read, sessions }) => ({
    ...read,
    analyzedSessions: sessions.size,
  }));
}
