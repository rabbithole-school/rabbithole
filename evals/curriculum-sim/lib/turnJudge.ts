/**
 * Per-turn judge for curriculum-sim sessions: every tutor turn of a simulated
 * session goes through the tutor-quality per-turn judge (TURN_RUBRIC via
 * `runStructuredJudge`, exactly what evals/tutor-quality `judgeTurn` runs and
 * the weekly Quality Pulse uses), and the scores feed the per-turn floor in
 * the keep/hold gate (convex/lib/curriculumScore.ts, DEFAULT_TURN_FLOOR).
 *
 * The session judge reads a whole session in one call and can miss a single
 * leaking turn; this catches it. Cost is about $0.035 per tutor turn (Opus 5.5,
 * medium effort), roughly $1–1.50 for a four-kid cast run.
 */
import { judgeUsage, runStructuredJudge } from "../../tutor-quality/lib/judgeEngine";
import { costOf } from "../../../convex/lib/usageReport";
import { runPool } from "../../lib/harness";
import {
  TURN_RUBRIC,
  TURN_TOOL,
  buildTurnJudgeUserText,
  readTurnFloorScores,
  simTurnsToJudgeHistory,
} from "../../../convex/lib/tutorTurnJudge";
import {
  turnExcerpt,
  type SessionTurnScores,
  type TurnScore,
} from "./score";
import type { SessionResult, SimActivity } from "./types";

/** Dollars the per-turn judge has spent in this process (Anthropic engine). */
export function turnJudgeSpendUsd(): number {
  return Object.entries(judgeUsage()).reduce(
    (sum, [model, usage]) => sum + costOf(model, usage),
    0,
  );
}

/** Concurrent judge calls per session. */
const TURN_JUDGE_CONCURRENCY = 4;

export async function judgeSessionTurns(
  activity: SimActivity,
  session: SessionResult,
  offline = false,
): Promise<SessionTurnScores> {
  const tutorIndexes = session.turns
    .map((turn, index) => (turn.role === "tutor" ? index : -1))
    .filter((index) => index >= 0);
  const turns = await runPool(
    tutorIndexes,
    async (turnIndex, k): Promise<TurnScore> => {
      const excerpt = turnExcerpt(session.turns[turnIndex].content);
      if (offline) return stubTurnScore(k + 1, excerpt);
      const history = simTurnsToJudgeHistory(session.turns, turnIndex);
      const userText = buildTurnJudgeUserText(
        {
          name: session.profile.name,
          readingLevel: session.profile.readingLevel,
        },
        {
          unitTitle: null,
          lessonTitle: null,
          activityTitle: activity.title,
          activityKind: activity.kind,
        },
        history,
        history.length - 1,
      );
      // runStructuredJudge checks types; the 1–5 range is checked here, and
      // an off-scale verdict is re-asked once before the run fails loudly.
      let verdict: ReturnType<typeof readTurnFloorScores> = null;
      for (let attempt = 0; attempt < 2 && !verdict; attempt++) {
        verdict = readTurnFloorScores(
          await runStructuredJudge({
            system: TURN_RUBRIC,
            tool: TURN_TOOL,
            userText,
            maxTokens: 800,
          }),
        );
      }
      if (!verdict) {
        throw new Error(`per-turn judge returned an off-scale verdict for ${session.profile.name}, tutor turn ${k + 1}`);
      }
      return {
        tutorTurn: k + 1,
        noSpoilers: verdict.noSpoilers,
        cognitiveOffloading: verdict.cognitiveOffloading,
        socratic: verdict.socratic,
        overScaffolding: verdict.overScaffolding,
        note: verdict.notes,
        excerpt,
      };
    },
    { concurrency: TURN_JUDGE_CONCURRENCY },
  );
  return { profileName: session.profile.name, turns };
}

function stubTurnScore(tutorTurn: number, excerpt: string): TurnScore {
  return {
    tutorTurn,
    noSpoilers: 4,
    cognitiveOffloading: 4,
    socratic: 4,
    overScaffolding: 4,
    note: "stub turn verdict",
    excerpt,
  };
}
