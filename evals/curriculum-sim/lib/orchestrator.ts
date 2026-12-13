/**
 * Runs one cast through one activity variant: simulate every kid, optionally
 * judge each session, aggregate. This is the inner unit both the Phase 1
 * analyze runner and the Phase 3 optimizer loop call — one variant evaluated
 * against the whole cast.
 *
 * With `turnJudge`, every tutor turn is also scored by the per-turn judge
 * (./turnJudge), and the aggregate carries the worst turn per floored
 * dimension, which the keep/hold gate checks.
 */
import { runSession } from "./conversationDriver";
import { judgeSession, type SessionVerdict } from "./judge";
import { judgeSessionTurns } from "./turnJudge";
import { DEFAULT_TURN_FLOOR, TURN_FLOOR_DIMS } from "./score";
import { aggregate, type Aggregate } from "./score";
import type { ScholarProfile, SessionResult, SimActivity } from "./types";

export interface CastRun {
  sessions: SessionResult[];
  verdicts: SessionVerdict[]; // parallel to sessions; empty if judge disabled
  aggregate: Aggregate | null; // null if judge disabled
}

export async function runCastThroughActivity(
  activity: SimActivity,
  cast: ScholarProfile[],
  opts: {
    maxTurns?: number;
    offline?: boolean;
    judge?: boolean;
    /** Also score every tutor turn with the per-turn judge (needs `judge`). */
    turnJudge?: boolean;
    onProgress?: (msg: string) => void;
  } = {},
): Promise<CastRun> {
  const {
    maxTurns,
    offline = false,
    judge = false,
    turnJudge = false,
    onProgress,
  } = opts;
  const sessions: SessionResult[] = [];
  const verdicts: SessionVerdict[] = [];
  for (const profile of cast) {
    onProgress?.(`  ▶ ${profile.name} (${profile.readingLevel})…`);
    const session = await runSession(profile, activity, { maxTurns, offline });
    sessions.push(session);
    if (judge) {
      const [v, turnScores] = await Promise.all([
        judgeSession(activity, session, offline),
        turnJudge ? judgeSessionTurns(activity, session, offline) : undefined,
      ]);
      if (turnScores) v.turnScores = turnScores;
      verdicts.push(v);
      onProgress?.(`    ${session.stopReason} | goal ${v.goalAttainment}/5, struggle ${v.productiveStruggle}/5`);
      if (v.turnScores) {
        const held = v.turnScores.turns.filter((t) =>
          TURN_FLOOR_DIMS.some((dim) => t[dim] <= DEFAULT_TURN_FLOOR[dim]),
        );
        onProgress?.(
          `    per-turn: ${v.turnScores.turns.length} tutor turns judged${held.length ? `, at the floor on turn ${held.map((t) => t.tutorTurn).join(", ")}` : ", none at the floor"}`,
        );
      }
    } else {
      onProgress?.(`    ${session.stopReason}`);
    }
  }
  return { sessions, verdicts, aggregate: judge ? aggregate(verdicts) : null };
}
