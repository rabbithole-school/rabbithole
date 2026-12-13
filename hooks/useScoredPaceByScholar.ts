"use client";

/**
 * The Pace lens's readings for scored levels (Reading & writing, the Science
 * categories), by scholar then competency key, for CompetencyClassMatrix's
 * `scoredPaceByScholar`: a scholar missing from the map is still loading, and
 * a refused read marks every part as failed rather than "no pace yet".
 */

import { useMemo } from "react";
import { api } from "@/convex/_generated/api";
import { frameworkFor } from "@/shared/competencyFrameworks";
import { SCORED_PACE_READ_FAILED, type ScoredPaceReading } from "@/shared/paceLens";
import { usePerScholarQuery } from "./usePerScholarQuery";

/** Pass null scholar ids to read nothing (the lens is off, or the roster loads). */
export function useScoredPaceByScholar(
  framework: string,
  scholarIds: readonly string[] | null,
): ReadonlyMap<string, ReadonlyMap<string, ScoredPaceReading>> {
  const results = usePerScholarQuery(api.competencyScores.paceForScholar, scholarIds, { framework });
  return useMemo(() => {
    const byScholar = new Map<string, ReadonlyMap<string, ScoredPaceReading>>();
    for (const scholarId of scholarIds ?? []) {
      const result = results[scholarId];
      if (result === undefined) continue;
      byScholar.set(
        scholarId,
        result instanceof Error
          ? new Map(frameworkFor(framework).competencies.map((c) => [c.key, SCORED_PACE_READ_FAILED]))
          : new Map(result.map((entry) => [entry.competency, entry.reading])),
      );
    }
    return byScholar;
  }, [framework, scholarIds, results]);
}
