/**
 * Phase 1 runner — ANALYZE (simulate + judge, no edits).
 *
 *   pnpm eval:tsx evals/curriculum-sim/run.ts \
 *     --activity evals/curriculum-sim/scripts/halving-shapes.json \
 *     --cast evals/curriculum-sim/scripts/cast.json --judge [--turn-judge]
 *
 * Simulates each synthetic scholar PLAYING THROUGH the activity against the real
 * production tutor, optionally judges each session (curriculum-fit + protected
 * tutor-quality dims), and writes a transcripts+scores report. No improver/loop
 * yet (Phases 2–3). Question it answers: how does this activity, as written,
 * fare across a diverse cast — and where do kids stall?
 *
 * Flags: --activity <p> --cast <p> [--judge] [--turn-judge] [--turns N] [--out dir] [--offline]
 *   --turn-judge also scores every tutor turn with the per-turn judge (with
 *   --judge; about $1–1.50 more per four-kid cast) and reports the worst turn
 *   on the gate's per-turn floor.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PRICING } from "../../convex/lib/usageReport";
import { runCastThroughActivity } from "./lib/orchestrator";
import { turnJudgeSpendUsd } from "./lib/turnJudge";
import { simModel, simTokens } from "./lib/scholarSimulator";
import { toolTextEvents, tutorModel, tutorTokens } from "./lib/runTutor";
import { judgeModel, judgeTokens } from "./lib/judge";
import { renderAnalyzeReport } from "./lib/report";
import type { ScholarProfile, SimActivity } from "./lib/types";
import { writeRunArtifacts } from "../lib/harness";

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const has = (name: string) => process.argv.includes(`--${name}`);

async function main() {
  const activityPath = arg("activity");
  const castPath = arg("cast");
  if (!activityPath || !castPath) {
    console.error("Usage: --activity <path> --cast <path> [--judge] [--turn-judge] [--turns N] [--out dir] [--offline]");
    process.exit(1);
  }
  const offline = has("offline");
  const judge = has("judge");
  const turnJudge = judge && has("turn-judge");
  const maxTurns = Number(arg("turns", "10"));
  const outDir = arg("out", "evals/curriculum-sim/out")!;

  const activity: SimActivity = JSON.parse(readFileSync(activityPath, "utf8"));
  const cast: ScholarProfile[] = JSON.parse(readFileSync(castPath, "utf8"));

  if (!offline && !process.env.ANTHROPIC_API_KEY) {
    console.error("No ANTHROPIC_API_KEY set. Re-run with --offline for a stubbed demo, or export a key.");
    process.exit(1);
  }

  console.error(`Activity: "${activity.title}" — ${cast.length} scholars${judge ? " + judge" : ""}${turnJudge ? " + per-turn judge" : ""}${offline ? " (OFFLINE)" : ""}`);
  const run = await runCastThroughActivity(activity, cast, {
    maxTurns,
    offline,
    judge,
    turnJudge,
    onProgress: (m) => console.error(m),
  });

  writeRunArtifacts({
    outDir,
    runs: { activity, ...run },
    report: renderAnalyzeReport(activity, run, offline),
    runsFile: "sessions.json",
  });
  console.error(`\nWrote ${outDir}/report.md and sessions.json`);
  if (toolTextEvents.length) {
    writeFileSync(join(outDir, "tool-text.json"), JSON.stringify(toolTextEvents, null, 2));
    console.error(
      `Tutor wrote tool-call text in ${toolTextEvents.length} turn(s); raw vs sanitized in tool-text.json`,
    );
  }
  if (!offline) {
    console.error(
      `Tokens — tutor ${tutorTokens.input}/${tutorTokens.output} (cache write ${tutorTokens.cacheWrite}, read ${tutorTokens.cacheRead}), sim ${simTokens.input}/${simTokens.output}, judge ${judgeTokens.input}/${judgeTokens.output}`,
    );
    console.error(`Estimated cost: $${estimateCost().toFixed(2)}`);
    if (turnJudge) console.error(`Per-turn judge spend: $${turnJudgeSpendUsd().toFixed(2)}`);
  }
}

/** List-price estimate from the usage-report price table (unknown model → $0). */
function estimateCost(): number {
  const usd = (tokens: number, perMillion: number) => (tokens * perMillion) / 1e6;
  const t = PRICING[tutorModel];
  const s = PRICING[simModel];
  const j = PRICING[judgeModel];
  const tutor = t
    ? usd(tutorTokens.input, t.input) +
      usd(tutorTokens.cacheWrite, t.cacheWrite) +
      usd(tutorTokens.cacheRead, t.cacheRead) +
      usd(tutorTokens.output, t.output)
    : 0;
  const sim = s ? usd(simTokens.input, s.input) + usd(simTokens.output, s.output) : 0;
  const judge = j ? usd(judgeTokens.input, j.input) + usd(judgeTokens.output, j.output) : 0;
  return tutor + sim + judge;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
