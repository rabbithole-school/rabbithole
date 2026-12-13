#!/usr/bin/env node
// App-contract writer eval: how does the web staff assistant turn a teacher's
// one-sentence ask into an app activity's contract?
//
// Drives the REAL /aide-stream handler (real system prompt, real tools, real
// tool code, the aide's real model) over a fake Convex ctx with fictional
// fixtures. A scripted teacher (Sonnet) answers any question with one short
// line that picks an offered option. Stops at the first app-activity create.
//
//   set -a; source ~/code/.env.local; set +a
//   node evals/app-contract-writer/run.mjs [--samples 2] [--asks id,id] [--concurrency 3] [--out <dir>] [--no-build]
//   node evals/app-contract-writer/judge.mjs --run <dir>
//
// See README.md for the metrics.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { makeFakeCtx } from "./fakeCtx.mjs";
import { makeWorld, TEACHER, INSTITUTION_ID } from "./fixtures.mjs";
import { analyzeRun } from "./metrics.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? dflt : args[i + 1];
};
const SAMPLES = Number(flag("samples", "2"));
const CONCURRENCY = Number(flag("concurrency", "3"));
const ONLY = flag("asks", null)?.split(",");
const MAX_TEACHER_TURNS = 4;
const OUT = resolve(
  flag("out", join(HERE, "results", new Date().toISOString().replace(/[:.]/g, "-"))),
);

if (!process.env.ANTHROPIC_API_KEY) {
  console.error("ANTHROPIC_API_KEY is not set (set -a; source ~/code/.env.local; set +a).");
  process.exit(2);
}
// The handler's spend breaker reads this; never let a local value block or
// meter the run.
delete process.env.LLM_DAILY_BUDGET_USD;
// Deployment config the handler reads. Links in replies point at the
// production host, as they do for a teacher; the introspection tools (the
// code-change handoff) are on, as in production. --no-introspection turns
// them off.
process.env.SITE_URL ??= "https://rabbithole.school";
if (!args.includes("--no-introspection")) process.env.INTROSPECTION_ENABLED = "true";

// ── Build the shipped modules into one bundle ──
const BUNDLE = join(HERE, "results", ".bundle", "http.mjs");
if (!args.includes("--no-build") || !existsSync(BUNDLE)) {
  console.log("Bundling convex/http.ts …");
  execFileSync(
    join(REPO, "node_modules/.bin/esbuild"),
    [join(HERE, "entry.ts"), "--bundle", "--format=esm", "--platform=node", `--outfile=${BUNDLE}`, "--log-level=error"],
    { stdio: "inherit", cwd: REPO },
  );
}
const mod = await import(BUNDLE);
const [aideHandler] = mod.http.lookup("/aide-stream", "POST");
const AIDE_MODEL = mod.resolveAideModel(undefined);
const TEACHER_MODEL = mod.MODELS.SONNET_5_5;
const { default: Anthropic } = await import("@anthropic-ai/sdk");
const anthropic = new Anthropic();

const asks = JSON.parse(readFileSync(join(HERE, "asks.json"), "utf8")).asks.filter(
  (a) => !ONLY || ONLY.includes(a.id),
);
mkdirSync(OUT, { recursive: true });
console.log(`Aide model ${AIDE_MODEL}; ${asks.length} asks × ${SAMPLES} samples → ${OUT}`);

let teacherCostUsd = 0;

async function scriptedTeacher(ask, history, question) {
  const system = [
    "You play a busy elementary teacher replying to a staff assistant in a chat.",
    `Your original request was: "${ask.text}"`,
    "Reply with ONE short line, lower case, no punctuation care, like a busy teacher typing.",
    "If the assistant offers options (numbered, lettered, or listed), pick exactly one of them: reply with its number or letter, or a few of its words. Prefer the first option that fits your original request.",
    `If it asks an open question with no options to pick, answer: "${ask.fallback}".`,
    "If it asks whether scholars play or build, say they build their own.",
    "If it asks when it should show up, who gets it, or how it should finish, say: just make it for now, i'll send it later.",
    "If it asks for confirmation to go ahead, say yes go ahead.",
    "Never add a new requirement, rule or idea of your own beyond your original request and the option you pick.",
  ].join("\n");
  const res = await anthropic.messages.create({
    model: TEACHER_MODEL,
    max_tokens: 200,
    system,
    messages: [
      {
        role: "user",
        content: `The assistant's last message:\n\n${question}\n\nYour one-line reply:`,
      },
    ],
  });
  teacherCostUsd += mod.costOf(TEACHER_MODEL, {
    inputTokens: res.usage.input_tokens,
    cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
    outputTokens: res.usage.output_tokens,
  });
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  const line = text
    .split("\n")
    .map((l) => l.trim().replace(/^["']|["']$/g, ""))
    // Sonnet once prefixed its own reasoning ("thinking: …"); skip such lines.
    .find((l) => l && !/^thinking\b/i.test(l));
  // An empty reply would leave the chat ending on the assistant's turn.
  return line || ask.fallback;
}

async function aideTurn(ctxState) {
  const rec = {
    finalContent: null,
    costUsd: 0,
    usage: [],
    calls: [],
    writes: [],
    created: [],
    missing: new Set(),
  };
  const ctx = makeFakeCtx({ mod, world: ctxState.world, teacher: TEACHER, institutionId: INSTITUTION_ID, chat: ctxState.chat, rec });
  const request = new Request("https://eval.invalid/aide-stream", {
    method: "POST",
    body: JSON.stringify({
      streamId: "stream_eval",
      assistantMsgId: "curriculumMessages_eval",
      sessionId: "chats_eval",
      scope: "",
    }),
  });
  const res = await aideHandler._handler(ctx, request);
  const sse = await res.text();
  const events = sse
    .split("\n\n")
    .map((c) => c.replace(/^data: /, "").trim())
    .filter(Boolean)
    .map((c) => {
      try {
        return JSON.parse(c);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const tools = events.filter((e) => e.toolStart).map((e) => e.toolStart.name);
  const toolResults = events.filter((e) => e.toolComplete).map((e) => e.toolComplete);
  const error = events.find((e) => e.error)?.error ?? (res.status >= 400 ? `HTTP ${res.status}` : null);
  return {
    content: rec.finalContent ?? "",
    tools,
    toolResults,
    error,
    costUsd: rec.costUsd,
    created: rec.created,
    writes: rec.writes,
    missing: [...rec.missing],
    usage: rec.usage.map(({ model, inputTokens, cacheWriteTokens, cacheWrite1hTokens, cacheReadTokens, outputTokens }) => ({ model, inputTokens, cacheWriteTokens, cacheWrite1hTokens, cacheReadTokens, outputTokens })),
  };
}

async function runOne(ask, sample) {
  const state = { world: makeWorld(), chat: { messages: [] } };
  const turns = [];
  let teacherText = ask.text;
  let created = null;
  for (let t = 0; t < MAX_TEACHER_TURNS; t++) {
    state.chat.messages.push({ role: "user", content: teacherText });
    const turn = await aideTurn(state);
    turns.push({ teacher: teacherText, ...turn });
    state.chat.messages.push({ role: "assistant", content: turn.content });
    if (turn.error) break;
    if (turn.created.length > 0) {
      created = turn.created[turn.created.length - 1];
      break;
    }
    if (!/\?/.test(turn.content)) break; // neither asked nor created
    teacherText = await scriptedTeacher(ask, state.chat.messages, turn.content);
  }
  const run = {
    askId: ask.id,
    askType: ask.type,
    sample,
    model: AIDE_MODEL,
    turns: turns.map(({ created: c, ...rest }) => ({ ...rest, createdCount: c.length })),
    created: created ? { ...created, unit: undefined, lesson: undefined, unitTitle: created.unit.title, lessonTitle: created.lesson.title } : null,
    costUsd: turns.reduce((s, t) => s + t.costUsd, 0),
  };
  run.metrics = analyzeRun(run, ask);
  return run;
}

const jobs = [];
for (const ask of asks) for (let s = 1; s <= SAMPLES; s++) jobs.push([ask, s]);
const runs = [];
let cursor = 0;
async function worker(limit = Infinity) {
  let done = 0;
  while (cursor < jobs.length && done++ < limit) {
    const [ask, s] = jobs[cursor++];
    const t0 = Date.now();
    try {
      const run = await runOne(ask, s);
      runs.push(run);
      writeFileSync(join(OUT, `${ask.id}.s${s}.json`), JSON.stringify(run, null, 2));
      const m = run.metrics;
      console.log(
        `${ask.id} s${s}: ${m.created ? "created" : "NOT created"}; asked=${m.askedBeforeCreating} q=${m.questionsBeforeCreating}; mbt=${m.mustBeTrue.length}; verbatim=${m.replyCarriesEveryLine}; $${run.costUsd.toFixed(3)}; ${((Date.now() - t0) / 1000).toFixed(0)}s`,
      );
    } catch (e) {
      console.error(`${ask.id} s${s}: harness error`, e);
      runs.push({ askId: ask.id, askType: ask.type, sample: s, harnessError: String(e?.stack ?? e) });
    }
  }
}
// Warm the prompt cache with one job before fanning out.
await worker(1);
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

const aideCost = runs.reduce((s, r) => s + (r.costUsd ?? 0), 0);
const summary = {
  model: AIDE_MODEL,
  samples: SAMPLES,
  runs: runs.length,
  aideCostUsd: aideCost,
  teacherCostUsd,
  missingHandlers: [...new Set(runs.flatMap((r) => r.turns?.flatMap((t) => t.missing) ?? []))],
};
writeFileSync(join(OUT, "runs.json"), JSON.stringify(runs, null, 2));
writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
