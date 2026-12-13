/**
 * Quest idea-in-world eval, generation step (one arm). See judge.ts for the
 * judged A/B and the report; world.ts for what is real and what is stubbed.
 *
 * Each arm runs from its own checkout, so the prompts are that checkout's.
 * `--conditions=import` lets tsx's require() load the ESM-only packages the
 * Convex modules import (@convex-dev/auth/server).
 *
 *   set -a; source ~/code/.env.local; set +a
 *   NODE_OPTIONS=--conditions=import npx tsx evals/quest-idea-in-world/generate.ts --arm B --out <shared dir>
 *   (then in a detached origin/master worktree with these files copied in,
 *    and `appBrief` exported in convex/questProposals.ts if it isn't there)
 *   NODE_OPTIONS=--conditions=import npx tsx evals/quest-idea-in-world/generate.ts --arm A --out <shared dir>
 *   npx tsx evals/quest-idea-in-world/judge.ts --out <shared dir>
 *
 * Options: --samples 3, --scenarios id,id, --concurrency 3, --stage1-only,
 * --dry (render one request per stage and stop; no model calls),
 * --reuse-stage1 <label> (stage 2 only: take each sample's stage-1 card from
 * <out>/<label>/, so a builder-only prompt change keeps the same missions),
 * --history-file <json> (replay given conversations instead of the scenarios;
 * see HistoryCase below. Keep a file of real conversations, and the --out dir
 * it writes to, outside the repo).
 *
 * Per sample: stage 1 is the "Propose a Quest" chat (the opener, prod's
 * scripted reply, the scholar's line; the reply under test). If it shows an
 * app card, stage 2 approves that card into the Quest's one app activity and
 * runs the builder's kickoff turn, then the scenario's follow-up turn.
 */
import Anthropic from "@anthropic-ai/sdk";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEvalArgs, runPool } from "../lib/harness";

const HERE = __dirname;
const REPO = resolve(HERE, "../..");

const args = parseEvalArgs({
  arm: { default: "" },
  out: { default: join(HERE, "out"), allowOptionLikeValue: true },
  samples: { default: 3, parse: Number },
  scenarios: { default: "" as string },
  concurrency: { default: 3, parse: Number },
  dry: { default: false, boolean: true },
  stage1Only: { default: false, boolean: true, flag: "stage1-only" },
  reuseStage1: { default: "", flag: "reuse-stage1" },
  historyFile: { default: "", flag: "history-file", allowOptionLikeValue: true },
});
if (!args.arm) {
  console.error("Pass --arm <label> (A = origin/master, B = this branch).");
  process.exit(2);
}

// ── Keys and network: the model client only ─────────────────────────────
// The in-memory Convex runs scheduled functions for real (convex-test fires
// them on a timer). Strip every provider key from the environment and allow
// network only to the Anthropic API, so nothing the session writers schedule
// can call a model, Slack or anything else.
const apiKey = process.env.ANTHROPIC_API_KEY;
if (!apiKey && !args.dry) {
  console.error("ANTHROPIC_API_KEY is not set (set -a; source ~/code/.env.local; set +a).");
  process.exit(2);
}
for (const key of Object.keys(process.env)) {
  if (/API_KEY|SECRET|TOKEN/.test(key)) delete process.env[key];
}
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (async (input: unknown) => {
  throw new Error(`network blocked in this eval: ${String(input).slice(0, 80)}`);
}) as typeof fetch;
const anthropic = new Anthropic({
  apiKey: apiKey ?? "dry-run",
  fetch: ((url: string, init: RequestInit) => {
    if (!String(url).startsWith("https://api.anthropic.com/")) {
      throw new Error(`network blocked: ${url}`);
    }
    return realFetch(url, init);
  }) as typeof fetch,
  maxRetries: 4,
});
process.on("unhandledRejection", (err) => {
  // A scheduled function failing offline (no keys, no network) is expected.
  const message = err instanceof Error ? err.message : String(err);
  if (process.env.EVAL_DEBUG) console.error("[scheduled]", message.slice(0, 200));
});

// world.ts imports the Convex modules, so load it after the env is clean.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const world = require("./world") as typeof import("./world");

interface ScenarioFile {
  profiles: Record<string, import("./world").Profile>;
  scenarios: Array<{ id: string; profile: string; kind: string; line: string; turn2: string }>;
}
const file = JSON.parse(readFileSync(join(HERE, "scenarios.json"), "utf8")) as ScenarioFile;
const only = args.scenarios ? new Set(args.scenarios.split(",")) : null;
const scenarios = file.scenarios.filter((s) => !only || only.has(s.id));

const armDir = join(resolve(args.out), args.arm);
mkdirSync(armDir, { recursive: true });
const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO }).toString().trim();

type Job = { scenario: (typeof scenarios)[number]; sample: number };
const jobs: Job[] = scenarios.flatMap((scenario) =>
  Array.from({ length: args.dry ? 1 : args.samples }, (_, i) => ({ scenario, sample: i + 1 })),
);

function shownCard(turn: import("./world").TurnResult): import("./world").Card | null {
  const shown = turn.toolCalls.filter(
    (c) => c.name === "offer_quest_proposal" && !c.isError && c.result.startsWith("SHOWN"),
  );
  return shown.length ? (shown[shown.length - 1].input as import("./world").Card) : null;
}

async function runJob({ scenario, sample }: Job) {
  const path = join(armDir, `${scenario.id}.s${sample}.json`);
  if (!args.dry && existsSync(path)) {
    console.error(`skip ${scenario.id}.s${sample} (exists)`);
    return;
  }
  const profile = file.profiles[scenario.profile];
  const w = await world.makeWorld(profile);
  const t0 = Date.now();
  const chat = await world.makeProposalChat(w, scenario.line);
  // --reuse-stage1: the chat still exists (as in a fresh run), but its reply
  // and card are the earlier run's, so the builder gets the same mission.
  const reused = args.reuseStage1
    ? (JSON.parse(
        readFileSync(join(resolve(args.out), args.reuseStage1, `${scenario.id}.s${sample}.json`), "utf8"),
      ) as { sha: string; stage1: import("./world").TurnResult; card: import("./world").Card | null })
    : null;
  if (args.dry) {
    const r = await dryRender(w, chat, false);
    writeFileSync(join(armDir, `dry-stage1.${scenario.id}.json`), JSON.stringify(r, null, 2));
  }
  const stage1 = args.dry
    ? null
    : reused
      ? reused.stage1
      : await world.runTurn(w, anthropic, chat, { kickoff: false, platform: "native", keepRendered: sample === 1 });
  const card = reused ? reused.card : stage1 ? shownCard(stage1) : null;
  console.error(
    `[${args.arm}] ${scenario.id}.s${sample} stage1: card=${card ? card.kind : "none"}${stage1?.error ? ` ERROR ${stage1.error}` : ""}`,
  );

  let stage2: Record<string, unknown> | null = null;
  const dryCard: import("./world").Card = {
    scholar_words: scenario.line,
    mission: "Help my class see how a rocket's fuel decides how high it goes",
    kind: "app",
  };
  if ((card?.kind === "app" || args.dry) && !args.stage1Only) {
    const quest = await world.makeApprovedQuest(w, card ?? dryCard);
    if (args.dry) {
      const r = await dryRender(w, quest, true);
      writeFileSync(join(armDir, `dry-stage2.${scenario.id}.json`), JSON.stringify(r, null, 2));
      return;
    }
    const build1 = await world.runTurn(w, anthropic, quest, {
      kickoff: true,
      platform: "native",
      keepRendered: sample === 1,
    });
    const html1 = await world.currentAppHtml(w, quest);
    await world.addScholarTurn(w, quest, scenario.turn2);
    const build2 = await world.runTurn(w, anthropic, quest, {
      kickoff: false,
      platform: "native",
      keepRendered: sample === 1,
    });
    const html2 = await world.currentAppHtml(w, quest);
    stage2 = { build1, html1, build2, html2 };
    console.error(
      `[${args.arm}] ${scenario.id}.s${sample} stage2: html1=${html1?.length ?? 0} html2=${html2?.length ?? 0}${build1.error || build2.error ? ` ERROR ${build1.error ?? ""} ${build2.error ?? ""}` : ""}`,
    );
  }
  if (args.dry) return;
  writeFileSync(
    path,
    JSON.stringify(
      {
        arm: args.arm,
        sha,
        scenario: scenario.id,
        sample,
        profile,
        scenarioDef: scenario,
        stage1,
        card,
        ...(reused ? { stage1ReusedFrom: { label: args.reuseStage1, sha: reused.sha } } : {}),
        stage2,
        seconds: Math.round((Date.now() - t0) / 1000),
      },
      null,
      2,
    ),
  );
}

/** Render a turn without calling the model: the request as it would be sent. */
async function dryRender(
  w: import("./world").World,
  sessionId: import("../../convex/_generated/dataModel").Id<"sessions">,
  kickoff: boolean,
) {
  const fake = {
    beta: {
      messages: {
        toolRunner: (params: Record<string, unknown>) => {
          captured = params;
          return { [Symbol.asyncIterator]: async function* () {} };
        },
      },
    },
  };
  let captured: Record<string, unknown> | null = null;
  const r = await world.runTurn(w, fake as unknown as Anthropic, sessionId, {
    kickoff,
    platform: "native",
    keepRendered: true,
  });
  const c = captured as Record<string, unknown> | null;
  return {
    params: c
      ? {
          model: c.model,
          max_tokens: c.max_tokens,
          output_config: c.output_config,
          tool_choice: c.tool_choice,
          fallbacks: c.fallbacks,
          tools: (c.tools as Array<{ name: string }>).map((tool) => tool.name),
        }
      : null,
    rendered: r.rendered,
  };
}

/**
 * A conversation to replay (--history-file). A chat case regenerates the
 * tutor's reply to the last user row of `history`, in the chat `chat` names
 * (world.makeChatWithHistory). A builder case approves `builder` into the
 * Quest's one app activity and runs the kickoff build, then `turn2` if given.
 */
interface HistoryCase {
  id: string;
  set?: string;
  profile: import("./world").Profile;
  chat?: "propose" | "wonder";
  history?: import("./world").HistoryRow[];
  builder?: {
    scholar_words: string;
    mission: string;
    title?: string;
    turn2?: { content: string; inputModality?: "typed" | "spoken" | null };
  };
}

async function runHistoryJob({ c, sample }: { c: HistoryCase; sample: number }) {
  const path = join(armDir, `${c.id}.s${sample}.json`);
  if (existsSync(path)) {
    console.error(`skip ${c.id}.s${sample} (exists)`);
    return;
  }
  const w = await world.makeWorld(c.profile);
  // A real scholar has used Rabbithole before this conversation.
  await world.addEarlierSession(w);
  const t0 = Date.now();
  const out: Record<string, unknown> = { arm: args.arm, sha, caseId: c.id, set: c.set ?? null, sample, profile: c.profile };
  if (c.chat && c.history) {
    const sid = await world.makeChatWithHistory(w, c.chat, c.history);
    const turn = await world.runTurn(w, anthropic, sid, { kickoff: false, platform: "native", keepRendered: sample === 1 });
    out.stage1 = turn;
    out.card = shownCard(turn);
    console.error(`[${args.arm}] ${c.id}.s${sample}: card=${(out.card as { kind?: string } | null)?.kind ?? "none"}${turn.error ? ` ERROR ${turn.error}` : ""}`);
  } else if (c.builder) {
    const quest = await world.makeApprovedQuest(w, { ...c.builder, kind: "app" });
    const build1 = await world.runTurn(w, anthropic, quest, { kickoff: true, platform: "native", keepRendered: sample === 1 });
    const html1 = await world.currentAppHtml(w, quest);
    let build2 = null;
    let html2 = null;
    if (c.builder.turn2) {
      await world.addScholarTurn(w, quest, c.builder.turn2.content, c.builder.turn2.inputModality === "spoken" ? "spoken" : "typed");
      build2 = await world.runTurn(w, anthropic, quest, { kickoff: false, platform: "native", keepRendered: sample === 1 });
      html2 = await world.currentAppHtml(w, quest);
    }
    out.stage2 = { build1, html1, build2, html2 };
    console.error(`[${args.arm}] ${c.id}.s${sample}: html1=${html1?.length ?? 0} html2=${html2?.length ?? 0}${build1.error || build2?.error ? ` ERROR ${build1.error ?? ""} ${build2?.error ?? ""}` : ""}`);
  }
  out.seconds = Math.round((Date.now() - t0) / 1000);
  writeFileSync(path, JSON.stringify(out, null, 2));
}

async function main() {
  if (args.historyFile) {
    const cases = (JSON.parse(readFileSync(resolve(args.historyFile), "utf8")) as { cases: HistoryCase[] }).cases
      .filter((c) => !only || only.has(c.id));
    const hjobs = cases.flatMap((c) => Array.from({ length: args.samples }, (_, i) => ({ c, sample: i + 1 })));
    console.error(`arm ${args.arm} @ ${sha.slice(0, 9)}: ${hjobs.length} replays → ${armDir}`);
    await runPool(hjobs, runHistoryJob, { concurrency: args.concurrency });
    console.error("done");
    process.exit(0);
  }
  console.error(`arm ${args.arm} @ ${sha.slice(0, 9)}: ${jobs.length} samples → ${armDir}`);
  await runPool(jobs, runJob, { concurrency: args.concurrency });
  console.error("done");
  // convex-test keeps scheduled-function timers alive.
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
