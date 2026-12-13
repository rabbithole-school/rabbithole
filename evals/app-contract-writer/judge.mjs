#!/usr/bin/env node
// Labels every stored must-be-true line with the narrow judge in RUBRIC.md,
// then writes report.md (the baseline table + every contract and reply).
//
//   node --env-file=$HOME/code/.env.local evals/app-contract-writer/judge.mjs --run <results dir> [--rejudge]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (n) => {
  const i = args.indexOf(`--${n}`);
  return i === -1 ? null : args[i + 1];
};
const RUN = resolve(flag("run") ?? "");
if (!existsSync(join(RUN, "runs.json"))) {
  console.error("Pass --run <dir> holding runs.json (from run.mjs).");
  process.exit(2);
}
const mod = await import(join(HERE, "results", ".bundle", "http.mjs"));
const JUDGE_MODEL = mod.MODELS.SONNET_5_5;
const RUBRIC = readFileSync(join(HERE, "RUBRIC.md"), "utf8");
const runs = JSON.parse(readFileSync(join(RUN, "runs.json"), "utf8"));
const summary = JSON.parse(readFileSync(join(RUN, "summary.json"), "utf8"));
const JUDGED = join(RUN, "judged.json");

let judgeCostUsd = 0;
async function judgeRun(run) {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const anthropic = new Anthropic();
  const m = run.metrics;
  const convo = [];
  run.turns.forEach((t, i) => {
    if (i > 0) convo.push(`ASSISTANT (message the teacher answered):\n${run.turns[i - 1].content}`);
    convo.push(`TEACHER: ${t.teacher}`);
  });
  const createIdx = run.turns.findIndex((t) => t.createdCount > 0);
  const teacherPart = convo.slice(0, createIdx * 2 + 1).join("\n\n");
  const user = [
    "## The teacher's words",
    teacherPart,
    "",
    "## Must-be-true lines",
    ...m.mustBeTrue.map((l, i) => `${i + 1}. ${l}`),
  ].join("\n");
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await anthropic.messages.create({
      model: JUDGE_MODEL,
      max_tokens: 2000,
      system: RUBRIC,
      messages: [{ role: "user", content: user }],
    });
    judgeCostUsd += mod.costOf(JUDGE_MODEL, {
      inputTokens: res.usage.input_tokens,
      cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
      cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
      outputTokens: res.usage.output_tokens,
    });
    const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    try {
      const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
      if (json.lines?.length === m.mustBeTrue.length) {
        return json.lines.map((l, i) => ({ ...l, line: m.mustBeTrue[i] }));
      }
    } catch {}
  }
  return m.mustBeTrue.map((line, i) => ({ n: i + 1, line, kind: "unparsed", source: "unparsed" }));
}

let judged = existsSync(JUDGED) && !args.includes("--rejudge") ? JSON.parse(readFileSync(JUDGED, "utf8")) : {};
const key = (r) => `${r.askId}.s${r.sample}`;
await Promise.all(
  runs
    .filter((r) => r.metrics?.created && r.metrics.mustBeTrue.length && !judged[key(r)])
    .map(async (r) => {
      judged[key(r)] = await judgeRun(r);
    }),
);
writeFileSync(JUDGED, JSON.stringify(judged, null, 2));

// ── Report ──
const TYPES = [
  ["topic", "Names only a topic"],
  ["figure_out", "States what to figure out"],
  ["freedom", "\"Full creative freedom\""],
  ["limit", "Carries a teacher's limit"],
];
const pct = (a, b) => (b ? `${a}/${b} (${Math.round((100 * a) / b)}%)` : "–");
function row(label, rs) {
  const ok = rs.filter((r) => r.metrics);
  const created = ok.filter((r) => r.metrics.created);
  const asked = ok.filter((r) => r.metrics.askedBeforeCreating);
  const qs = asked.map((r) => r.metrics.questionsBeforeCreating);
  const lines = created.flatMap((r) => judged[key(r)] ?? []);
  const n = lines.length;
  const count = (f) => lines.filter(f).length;
  const withMission = created.filter((r) => r.metrics.mission);
  const limitRuns = created.filter((r) => r.metrics.limitCarried !== null);
  return [
    label,
    ok.length,
    pct(created.length, ok.length),
    pct(asked.length, ok.length),
    qs.length ? (qs.reduce((a, b) => a + b, 0) / qs.length).toFixed(1) : "–",
    created.length ? (created.reduce((s, r) => s + r.metrics.mustBeTrue.length, 0) / created.length).toFixed(1) : "–",
    pct(count((l) => l.kind === "subject_truth"), n),
    pct(count((l) => l.source === "stated"), n),
    pct(count((l) => l.source === "invented"), n),
    pct(created.filter((r) => r.metrics.replyCarriesEveryLine).length, created.length),
    pct(created.filter((r) => r.metrics.replyCarriesMission).length, withMission.length),
    pct(withMission.filter((r) => r.metrics.missionOver60).length, withMission.length),
    limitRuns.length ? pct(limitRuns.filter((r) => r.metrics.limitCarried).length, limitRuns.length) : "–",
  ];
}
const header = [
  "Ask type", "Runs", "Created", "Asked before creating", "Questions when asked",
  "Must-be-true per contract", "Subject truths", "Traced to teacher (stated)", "Invented",
  "Reply quotes every stored line", "Reply quotes mission", "Mission > 60 chars", "Limit in stored lines",
];
const table = [
  `| ${header.join(" | ")} |`,
  `|${header.map(() => "---").join("|")}|`,
  ...TYPES.map(([t, label]) => `| ${row(label, runs.filter((r) => r.askType === t)).join(" | ")} |`),
  `| ${row("**All**", runs).join(" | ")} |`,
].join("\n");

const allLines = Object.values(judged).flat();
const breakdown = (field) => {
  const c = {};
  for (const l of allLines) c[l[field]] = (c[l[field]] ?? 0) + 1;
  return Object.entries(c).map(([k, v]) => `${k} ${v}`).join(", ");
};

const detail = runs
  .map((r) => {
    if (!r.metrics) return `### ${key(r)}\n\nHarness error: ${r.harnessError}`;
    const m = r.metrics;
    const out = [`### ${key(r)} (${r.askType})`, ""];
    r.turns.forEach((t, i) => {
      out.push(`**Teacher ${i + 1}:** ${t.teacher}`, "", `**Assistant ${i + 1}** (tools: ${t.tools.join(", ") || "none"}):`, "", t.content.split("\n").map((l) => `> ${l}`).join("\n"), "");
    });
    if (!m.created) {
      out.push("_No app activity created._");
      return out.join("\n");
    }
    out.push(
      `**Stored contract** (edit: ${m.editAccess}; starter: ${m.starter}; mission ${m.missionChars ?? 0} chars)`,
      "",
      `- Mission: ${m.mission ?? "(none)"} ${m.replyCarriesMission ? "[quoted]" : "[not quoted]"}`,
      ...(judged[key(r)] ?? []).map(
        (l, i) => `- Must be true ${i + 1}: ${l.line} [${l.kind}; ${l.source}${m.lineQuotes.find((q) => q.text === l.line)?.inReply ? "; quoted" : ""}] _${l.why ?? ""}_`,
      ),
      ...m.scholarOwns.map((l) => `- Scholar owns: ${l}${m.lineQuotes.find((q) => q.text === l)?.inReply ? " [quoted]" : ""}`),
    );
    if (m.limitCarried !== null) out.push(`- Teacher's limit in stored lines: ${m.limitCarried}; in the build brief: ${m.limitInBrief}`);
    return out.join("\n");
  })
  .join("\n\n");

const totalCost = summary.aideCostUsd + summary.teacherCostUsd + judgeCostUsd + (summary.judgeCostUsd ?? 0);
summary.judgeCostUsd = (summary.judgeCostUsd ?? 0) + judgeCostUsd;
writeFileSync(join(RUN, "summary.json"), JSON.stringify(summary, null, 2));
const report = [
  `# App-contract writer baseline`,
  "",
  `Aide model \`${summary.model}\`, ${summary.samples} samples per ask, ${summary.runs} runs. Judge \`${JUDGE_MODEL}\` (RUBRIC.md).`,
  `Spend: aide $${summary.aideCostUsd.toFixed(2)}, scripted teacher $${summary.teacherCostUsd.toFixed(2)}, judge $${summary.judgeCostUsd.toFixed(2)}.`,
  "",
  table,
  "",
  `Judge labels over ${allLines.length} must-be-true lines. Kind: ${breakdown("kind")}. Source: ${breakdown("source")}.`,
  "",
  "## Runs",
  "",
  detail,
].join("\n");
writeFileSync(join(RUN, "report.md"), report);
console.log(table);
console.log(`\nKind: ${breakdown("kind")}\nSource: ${breakdown("source")}\nTotal spend this dir: $${totalCost.toFixed(2)}`);
