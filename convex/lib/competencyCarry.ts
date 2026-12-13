/**
 * What a scoring pass may carry forward instead of asking the model again
 * (convex/competencyScoring.ts). Pure: no clock, no database.
 *
 * Re-running the fit check or the placement on unchanged work gave different
 * answers (a framework bump on 2026-11-25 re-scored every scholar: levels
 * fell to "No data" and moved half a grade with nothing in the work changed).
 * So:
 *
 *   - A FIT VERDICT (piece × competency) is decided once and reused while the
 *     piece's content hash and that competency's fit rubric hash are the same
 *     (table competencyFitVerdicts). Only new pairs are open questions.
 *   - A competency whose fit pieces (keys and content) and placement rubric
 *     hash match its current competencyScores row KEEPS that row: no
 *     placement calls, no new row. `force` re-places, and never re-judges fit.
 *
 * Rows scored before verdicts were stored seed them (`seedFromRow`).
 */

import type { Competency } from "../../shared/competencyFrameworks";
import { mayEvidence, pieceKeyOf, type EvidencePiece } from "./competencyEvidence";

export interface StoredVerdict {
  competency: string;
  rubricHash: string;
  fit: boolean;
  source: "model" | "seeded";
  at: number;
}

export interface StoredVerdictDoc {
  pieceKey: string;
  contentHash: string;
  verdicts: StoredVerdict[];
}

/** The fields of a current competencyScores row the carry decisions read. */
export interface CurrentScoreRow {
  competency: string;
  status: "level" | "no_data" | "suggestion";
  noDataReason?: "no_pieces" | "too_few_pieces" | "not_elicited";
  pieces: { kind: string; refId: string; title: string; date: number; contentHash?: string }[];
  scoredAt: number;
  rubricHash?: string;
}

export interface FitPlan {
  /** competency key → piece id → the verdict that stands. */
  known: Map<string, Map<string, { fit: boolean; source: "model" | "seeded" }>>;
  /** competency key → piece ids still to judge, in evidence order. */
  open: Map<string, string[]>;
  /** How many verdicts were seeded from legacy rows this pass. */
  seeded: number;
}

/**
 * Seed one verdict from a row scored before verdicts were stored (no
 * `rubricHash`): a piece dated at or before that pass was in the evidence it
 * judged (the gatherer keeps the newest pieces, and an edit moves a piece's
 * date forward), so it fit exactly when the row lists it. Null when the row
 * can't say: a newer row, a suggestion, or a piece edited or added since.
 */
export function seedFromRow(
  row: CurrentScoreRow | undefined,
  piece: Pick<EvidencePiece, "kind" | "refId" | "date">,
): boolean | null {
  if (!row || row.rubricHash !== undefined || row.status === "suggestion") return null;
  if (piece.date > row.scoredAt) return null;
  const key = pieceKeyOf(piece);
  return row.pieces.some((p) => pieceKeyOf(p) === key);
}

/**
 * Sort every (piece, competency) pair into a verdict that stands or an open
 * question. A pair the code rule forbids (`mayEvidence`) is a standing
 * not-fit and never asked.
 */
export function planFit(args: {
  competencies: readonly Competency[];
  pieces: readonly EvidencePiece[];
  contentHashes: ReadonlyMap<string, string>;
  fitRubrics: ReadonlyMap<string, string>;
  stored: readonly StoredVerdictDoc[];
  currentRows: readonly CurrentScoreRow[];
}): FitPlan {
  const docs = new Map(args.stored.map((d) => [d.pieceKey, d]));
  const rows = new Map(args.currentRows.map((r) => [r.competency, r]));
  const known: FitPlan["known"] = new Map();
  const open: FitPlan["open"] = new Map();
  let seeded = 0;
  for (const c of args.competencies) {
    const k = new Map<string, { fit: boolean; source: "model" | "seeded" }>();
    const o: string[] = [];
    for (const piece of args.pieces) {
      if (!mayEvidence(c, piece)) {
        k.set(piece.id, { fit: false, source: "model" });
        continue;
      }
      const doc = docs.get(pieceKeyOf(piece));
      if (doc) {
        const entry =
          doc.contentHash === args.contentHashes.get(piece.id)
            ? doc.verdicts.find((v) => v.competency === c.key && v.rubricHash === args.fitRubrics.get(c.key))
            : undefined;
        if (entry) k.set(piece.id, { fit: entry.fit, source: entry.source });
        else o.push(piece.id);
        continue;
      }
      const seed = seedFromRow(rows.get(c.key), piece);
      if (seed === null) {
        o.push(piece.id);
      } else {
        k.set(piece.id, { fit: seed, source: "seeded" });
        seeded += 1;
      }
    }
    known.set(c.key, k);
    open.set(c.key, o);
  }
  return { known, open, seeded };
}

/**
 * Whether a competency keeps its current row: the same fit pieces (by key,
 * and by content hash, or by date on a row stored before content hashes) and
 * the same placement rubric (a row stored before rubric hashes counts as the
 * current rubric). A "no pieces" row is never kept once there are pieces.
 */
export function keepsRow(args: {
  row: CurrentScoreRow | undefined;
  fitPieces: readonly EvidencePiece[];
  contentHashes: ReadonlyMap<string, string>;
  placementRubric: string;
  anyPieces: boolean;
  force: boolean;
}): boolean {
  const { row } = args;
  if (args.force || !row || row.status === "suggestion") return false;
  if ((row.rubricHash ?? args.placementRubric) !== args.placementRubric) return false;
  if (row.noDataReason === "no_pieces" && args.anyPieces) return false;
  if (row.pieces.length !== args.fitPieces.length) return false;
  const stored = new Map(row.pieces.map((p) => [pieceKeyOf(p), p]));
  return args.fitPieces.every((piece) => {
    const was = stored.get(pieceKeyOf(piece));
    if (!was) return false;
    return was.contentHash !== undefined
      ? was.contentHash === args.contentHashes.get(piece.id)
      : was.date === piece.date;
  });
}
