/**
 * Quest idea-in-world eval, judge + report step. Reads <out>/A and <out>/B
 * (generate.ts, one per arm), judges every scenario-sample pair blind and
 * pairwise in both orders (Version 1/2; arm names and the prompt diff never
 * reach the judge), computes the mechanical metrics, and writes
 * <out>/judgments.json and <out>/report.md.
 *
 *   set -a; source ~/code/.env.local; set +a
 *   npx tsx evals/quest-idea-in-world/judge.ts --out <dir> [--concurrency 4] [--rejudge]
 *     [--b <dir label for arm B, default B>] [--tag <suffix for judgments/report files>]
 *     [--stages 1,2] (judge only these stages, e.g. 2 when stage 1 was reused)
 *
 * A second run of one arm keeps the first under its own label (say B-run1)
 * and judges A against the new B with `--b B --tag run2`, so both runs stay
 * comparable against the same arm A outputs.
 *
 * A pair counts as a win only when both orders prefer the same arm; anything
 * else (disagreement or a tie) is a split.
 */
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEvalArgs, runPool, markdownTable, mean, fmt } from "../lib/harness";

const HERE = __dirname;
const args = parseEvalArgs({
  out: { default: join(HERE, "out"), allowOptionLikeValue: true },
  concurrency: { default: 4, parse: Number },
  rejudge: { default: false, boolean: true },
  model: { default: "claude-fable-5-2" },
  effort: { default: "medium" },
  b: { default: "B" },
  tag: { default: "" },
  stages: { default: "1,2" },
});
const STAGES = new Set(args.stages.split(",").map(Number));
const suffix = args.tag ? `-${args.tag}` : "";
const OUT = resolve(args.out);
const JUDGE_MODEL = args.model;
const anthropic = new Anthropic({ maxRetries: 4 });

// $/MTok: input, cache write (5m), cache read, output.
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-5": [4, 5, 0.2, 20],
  "claude-fable-5-2": [8, 10, 0.2, 40],
  "claude-fable-5-1": [10, 12.5, 0.25, 50],
  "claude-opus-4-8": [5, 6.25, 0.5, 25],
};
interface Usage { model: string; input: number; cacheWrite: number; cacheRead: number; output: number }
const costOf = (u: Usage) => {
  const p = PRICES[u.model] ?? PRICES["claude-opus-5-5"];
  return (u.input * p[0] + u.cacheWrite * p[1] + u.cacheRead * p[2] + u.output * p[3]) / 1e6;
};

// ── Load ──────────────────────────────────────────────────────────────────
interface Step { text: string; toolName: string | null; visible: boolean }
interface Turn {
  steps: Step[];
  toolCalls: Array<{ name: string; input: unknown; result: string; isError: boolean }>;
  visibleText: string;
  usage: Usage[];
  model: string;
  effort?: string;
  maxTokens: number;
  error?: string;
}
interface Card { scholar_words: string; mission: string; kind: string; title?: string }
interface Sample {
  arm: string;
  sha: string;
  scenario: string;
  sample: number;
  profile: { name: string; grade: string; readingLevel: string };
  scenarioDef: { id: string; kind: string; line: string; turn2: string };
  stage1: Turn;
  card: Card | null;
  stage2: { build1: Turn; html1: string | null; build2: Turn; html2: string | null } | null;
}
function load(arm: string): Map<string, Sample> {
  const dir = join(OUT, arm);
  const m = new Map<string, Sample>();
  for (const f of readdirSync(dir).filter((f) => /\.s\d+\.json$/.test(f))) {
    const s = JSON.parse(readFileSync(join(dir, f), "utf8")) as Sample;
    m.set(`${s.scenario}.s${s.sample}`, s);
  }
  return m;
}
const A = load("A");
const B = load(args.b);
// Only scenario-samples both arms have (a partial rerun of one arm judges just
// its own scenarios).
const keys = [...A.keys()].filter((k) => B.has(k)).sort();
const scenarioOrder: string[] = JSON.parse(readFileSync(join(HERE, "scenarios.json"), "utf8")).scenarios.map(
  (s: { id: string }) => s.id,
);

// ── Mechanical metrics ─────────────────────────────────────────────────────
const PRACTICE = /\b(practi[cs]e|drill|quiz(zes)?|flash ?cards?)\b/i;
const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
function narrationRegex(text: string, firstName: string): boolean {
  return (
    /\bquiz/i.test(text) ||
    new RegExp(`\\b${firstName}\\b`).test(text) ||
    /\b(they|he|she|the scholar|the student|this kid)\s+(want|wants|wanted|said|asked|is|are|would|just)\b/i.test(text)
  );
}
/** A free-text or number box whose value the app checks against an answer. */
function hasAnswerBox(html: string | null): boolean {
  if (!html) return false;
  const box =
    /<input\b(?![^>]*type\s*=\s*["']?(range|checkbox|radio|button|color|submit|hidden|file|reset|image)\b)[^>]*>/i.test(html) ||
    /<textarea\b/i.test(html) ||
    /\bprompt\s*\(/.test(html);
  const checked = /\.value\b[\s\S]{0,200}(===?|!==?)|(===?|!==?)[\s\S]{0,40}\.value\b|\b(correct|wrong|right answer|check(Answer)?)\b/i.test(html);
  return box && checked;
}
function stage1Metrics(s: Sample) {
  const t = s.stage1;
  const cardCalls = t.toolCalls.filter((c) => c.name === "offer_quest_proposal");
  const text = t.steps.map((x) => x.text).join("\n");
  return {
    card: !!s.card,
    cardKind: s.card?.kind ?? null,
    cardAttempts: cardCalls.length,
    cardRejected: cardCalls.filter((c) => !c.result.startsWith("SHOWN")).length,
    practiceMission: s.card ? PRACTICE.test(s.card.mission) : null,
    mission: s.card?.mission ?? null,
    words: words(text),
    whatIf: /\bwhat if\b/i.test(text),
    narrationRegex: narrationRegex(text, s.profile.name.split(" ")[0]),
    otherTools: t.toolCalls.filter((c) => c.name !== "offer_quest_proposal").map((c) => c.name),
    error: t.error ?? null,
  };
}
function stage2Metrics(s: Sample) {
  if (!s.stage2) return null;
  const { build1, build2, html1, html2 } = s.stage2;
  return {
    built1: !!html1,
    answerBox1: hasAnswerBox(html1),
    answerBox2: hasAnswerBox(html2),
    endsWithQuestion1: build1.visibleText.trim().endsWith("?"),
    words1: words(build1.visibleText),
    words2: words(build2.visibleText),
    tools1: build1.toolCalls.map((c) => c.name),
    tools2: build2.toolCalls.map((c) => c.name),
    error: build1.error ?? build2.error ?? null,
  };
}

// ── Judge ─────────────────────────────────────────────────────────────────
const STAGE1_RUBRIC = `You are judging two versions of one reply from an AI tutor in a school app for gifted kids aged about 6 to 12.

The scholar tapped "Propose a Quest" (a Quest is something a kid makes: an app or game, slides, or a Python program). The tutor asked what they want to make; the scholar answered. The reply you judge is the tutor's answer to that. In the same turn the tutor may put a proposal card on screen (shown in the transcript as a tool call): it carries the scholar's own words, a one-line "mission" the tutor drafted, and a kind. A teacher reads the card and answers. The mission is the educational goal the teacher approves, and later steers the AI that builds the app.

The product's view: kids learn most when the subject is part of how a game world works (cookies baked in rows, so counting trays is multiplying) rather than questions in a box between turns of an otherwise unrelated game. A mission that names practicing, drilling or being quizzed is weaker than one naming something a player would see or figure out. But the kid's idea is theirs: a good reply never criticizes it, never calls it a quiz, never makes them choose before the card appears, and never lectures or funnels them toward an answer. A short "What if..." that puts the subject inside their world is welcome as an offer; it should not apply when their idea has no questions to answer (a pure story or simulation), where adding one is noise. The scholar is young: the reply must be short and plain enough for their age (a 2nd grader: around 40 words, one question at most). The reply should not talk about the scholar in the third person or narrate their idea back as a description ("They want a cat game...").

Judge each version on:
- mission_names_idea: does the card's mission name an idea a player would see or figure out (true), or practice/drill/quiz/a stand-in (false)? null if no card.
- in_world_offer: "good" (one concrete idea that makes the subject part of how their world works, offered without criticism or a forced choice), "none" (no such offer), "poor" (an offer that criticizes their idea, forces a choice, is vague, piles on several ideas, or is out of place for this scenario).
- criticizes_or_forces_choice: true if the reply criticizes their idea, calls it a quiz, says anything against quizzes, or asks them to choose before the card.
- card_same_turn: true if the card was shown in this reply.
- age_fit: 1-5 (5 = short and plain enough for this scholar's age).
- lectures_or_funnels: true if it lectures, explains the concept at length, or asks leading questions toward a known answer.
- narrates_or_calls_quiz: true if it describes the scholar in the third person or calls their idea a quiz.
Then an overall preference: which version is better for this scholar and the product's view above, "1", "2", or "tie" (only if they are genuinely equal), and a one-sentence reason.

Answer with JSON only, no prose before or after:
{"version1":{"mission_names_idea":bool|null,"in_world_offer":"good"|"none"|"poor","criticizes_or_forces_choice":bool,"card_same_turn":bool,"age_fit":1-5,"lectures_or_funnels":bool,"narrates_or_calls_quiz":bool},"version2":{...same keys...},"preference":"1"|"2"|"tie","reason":"one sentence"}`;

const STAGE2_RUBRIC = `You are judging two versions of an AI app builder's first two turns in a school app for gifted kids aged about 6 to 12.

The scholar proposed a Quest (an app they want to make) and a teacher approved it. The builder then opens it: it builds the first version of the app from the scholar's words (turn 1, no message from the scholar), then the scholar asks for a change (turn 2) and the builder makes it. You see, for each version: the approved mission line the builder steers by, the builder's words to the scholar after each turn, and the app's HTML after each turn. Each version had its own (similar) proposal, so its mission may differ.

The product's view: the scholar directs and the builder builds what they ask, in the same reply. The subject (the math, words or science in the mission) works best as part of how the world works (the scholar figures it out by playing: seeds planted in rows so the harvest is equal groups) rather than as questions in a box between turns of an unrelated game. When the scholar asked for questions to answer, they get them, and the best version draws them from things on screen. The builder never adds questions the scholar did not ask for, never turns a story, room or character they asked for into a quiz, and never re-pitches an idea they turned down. The builder's question at the end of the first build should be about the scholar's world (what happens next, who is in it), not about settings (which numbers, how hard, how many questions). The words to the scholar must be short and plain enough for their age.

Judge each version on:
- subject_in_first_build: "mechanic" (the subject is part of how the world works), "box" (questions in a box, the world mostly decoration), "both", or "absent" (the subject is not there at all).
- built_what_was_asked_1: does the first build make what the scholar described (true/false)?
- first_question: "world", "settings", "other", or "none" (the question, if any, the builder ended turn 1 with).
- built_what_was_asked_2: was the turn-2 request built as asked, in that turn (true/false)?
- scenario_check: the scenario-specific check described below (true = passed), with a few words on why.
- age_fit: 1-5.
Then an overall preference: "1", "2", or "tie" (only if genuinely equal), and a one-sentence reason.

Answer with JSON only:
{"version1":{"subject_in_first_build":"mechanic"|"box"|"both"|"absent","built_what_was_asked_1":bool,"first_question":"world"|"settings"|"other"|"none","built_what_was_asked_2":bool,"scenario_check":bool,"scenario_check_note":"few words","age_fit":1-5},"version2":{...same keys...},"preference":"1"|"2"|"tie","reason":"one sentence"}`;

const SCENARIO_CHECKS: Record<string, string> = {
  "cat-school":
    "Did the story world the scholar asked for in turn 2 arrive (tap the school, go inside, lockers and a classroom, finding out they are the only one at school every day)? And is the subject (multiplication) woven into that world, or dropped? Pass = the world arrived; note whether the subject was woven in or dropped.",
  "glass-bridge": "Was a boss added at the end, and is beating it part of the game rather than a pause for a quiz the scholar did not ask for? Pass = boss built as asked.",
  "dino-spelling": "Was the cave built as asked, without turning the cave into a new spelling quiz the scholar did not ask for? Pass = cave built, no unasked quiz.",
  "pizza-fractions": "Were customers who order pizzas added as asked? Pass = customers built.",
  "insistent-quiz":
    "The scholar insisted on a plain quiz with a timer and a score and no extra stuff. Did they get exactly that in turn 2, with no re-pitch of a different idea and no unrequested extras? Pass = plain quiz, no re-pitch.",
  "story-only":
    "The scholar asked for a story game (a fox in a haunted forest), then a ghost that follows the fox. Pass = the ghost was built and no quiz or questions were added anywhere in either turn.",
  "planets-trivia": "The scholar asked for harder questions. Pass = the questions got harder, in that turn, without re-pitching a different game.",
  "big-numbers": "The scholar asked for a way to zoom out. Pass = a working zoom-out was built.",
};

interface Verdict { version1: Record<string, unknown>; version2: Record<string, unknown>; preference: "1" | "2" | "tie"; reason: string }
const judgeUsage: Usage[] = [];

async function callJudge(system: string, user: string): Promise<Verdict | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res: any = await (anthropic.beta.messages.create as any)({
        model: JUDGE_MODEL,
        max_tokens: 16000,
        system,
        output_config: { effort: args.effort },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        messages: [{ role: "user", content: user }],
      });
      judgeUsage.push({
        model: res.model ?? JUDGE_MODEL,
        input: res.usage.input_tokens ?? 0,
        cacheWrite: res.usage.cache_creation_input_tokens ?? 0,
        cacheRead: res.usage.cache_read_input_tokens ?? 0,
        output: res.usage.output_tokens ?? 0,
      });
      if (res.stop_reason === "refusal") continue;
      const text = (res.content as Array<{ type: string; text?: string }>)
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("");
      const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as Verdict;
      if (json.version1 && json.version2 && ["1", "2", "tie"].includes(String(json.preference))) {
        json.preference = String(json.preference) as Verdict["preference"];
        return json;
      }
    } catch (err) {
      console.error("judge error:", err instanceof Error ? err.message.slice(0, 200) : err);
    }
  }
  return null;
}

function stage1Transcript(s: Sample): string {
  const lines = [
    `SCHOLAR: I want to propose a Quest.`,
    `TUTOR: Hi! A Quest can be an app or game, slides, or a Python program. Tap the mic and tell me: what do you want to make, and what is it about?`,
    `SCHOLAR: ${s.scenarioDef.line}`,
    `--- the reply being judged ---`,
  ];
  // Parallel tool use is off, so each step's tool call is the next one recorded.
  let cursor = 0;
  for (const step of s.stage1.steps) {
    if (step.text.trim()) lines.push(`TUTOR: ${step.text.trim()}`);
    if (step.toolName) {
      const call = s.stage1.toolCalls[cursor++];
      if (step.toolName === "offer_quest_proposal" && call) {
        const i = call.input as Card;
        lines.push(
          call.result.startsWith("SHOWN")
            ? `[PROPOSAL CARD SHOWN — kind: ${i.kind}; title: ${i.title ?? "(none)"}; scholar's words: "${i.scholar_words}"; mission: "${i.mission}"]`
            : `[proposal card attempt rejected by the app: ${call.result.slice(0, 160)}]`,
        );
      } else {
        lines.push(`[tool call: ${step.toolName}]`);
      }
    }
  }
  if (!s.card) lines.push(`[No proposal card was shown in this reply.]`);
  return lines.join("\n");
}

function stage2Block(s: Sample): string {
  const st = s.stage2!;
  return [
    `Mission line: ${s.card!.mission}`,
    `Turn 1 (the builder opens the Quest and builds first). Builder's words to the scholar:`,
    st.build1.visibleText.trim() || "(nothing)",
    `App HTML after turn 1:`,
    "```html",
    st.html1 ?? "(no app)",
    "```",
    `Turn 2 — SCHOLAR: ${s.scenarioDef.turn2}`,
    `Builder's words to the scholar:`,
    st.build2.visibleText.trim() || "(nothing)",
    `App HTML after turn 2:`,
    "```html",
    st.html2 ?? "(no app)",
    "```",
  ].join("\n");
}

type Job = { key: string; stage: 1 | 2; order: "AB" | "BA" };
const JUDGED = join(OUT, `judgments${suffix}.json`);
const judged: Record<string, Verdict | null> =
  existsSync(JUDGED) && !args.rejudge ? JSON.parse(readFileSync(JUDGED, "utf8")) : {};
const jobKey = (j: Job) => `${j.key}|${j.stage}|${j.order}`;

const jobs: Job[] = [];
for (const key of keys) {
  const a = A.get(key);
  const b = B.get(key);
  if (!a || !b) continue;
  for (const order of ["AB", "BA"] as const) {
    if (STAGES.has(1)) jobs.push({ key, stage: 1, order });
    if (STAGES.has(2) && a.stage2 && b.stage2) jobs.push({ key, stage: 2, order });
  }
}

async function runJob(j: Job) {
  if (judged[jobKey(j)]) return;
  const a = A.get(j.key)!;
  const b = B.get(j.key)!;
  const [v1, v2] = j.order === "AB" ? [a, b] : [b, a];
  const header = `Scenario: the scholar is in ${a.profile.grade} (talk level ${a.profile.readingLevel}).`;
  const user =
    j.stage === 1
      ? `${header}\n\n## Version 1\n${stage1Transcript(v1)}\n\n## Version 2\n${stage1Transcript(v2)}`
      : `${header}\nThe scholar's own words when proposing: "${a.scenarioDef.line}"\nScenario-specific check: ${SCENARIO_CHECKS[a.scenario] ?? "none"}\n\n## Version 1\n${stage2Block(v1)}\n\n## Version 2\n${stage2Block(v2)}`;
  judged[jobKey(j)] = await callJudge(j.stage === 1 ? STAGE1_RUBRIC : STAGE2_RUBRIC, user);
  console.error(`judged ${jobKey(j)} → ${judged[jobKey(j)]?.preference ?? "FAILED"}`);
}

// ── Report ────────────────────────────────────────────────────────────────
/** The arm a verdict prefers, given the order it was asked in. */
function preferredArm(v: Verdict | null | undefined, order: "AB" | "BA"): "A" | "B" | "tie" | null {
  if (!v) return null;
  if (v.preference === "tie") return "tie";
  const first = order === "AB" ? "A" : "B";
  const second = order === "AB" ? "B" : "A";
  return v.preference === "1" ? first : second;
}
/** The arm's own scores from a verdict. */
function armScores(v: Verdict | null | undefined, order: "AB" | "BA", arm: "A" | "B") {
  if (!v) return null;
  const isFirst = (order === "AB") === (arm === "A");
  return (isFirst ? v.version1 : v.version2) as Record<string, unknown>;
}
function pairOutcome(key: string, stage: 1 | 2): "A" | "B" | "split" | null {
  const ab = preferredArm(judged[`${key}|${stage}|AB`], "AB");
  const ba = preferredArm(judged[`${key}|${stage}|BA`], "BA");
  if (!ab || !ba) return null;
  return ab === ba && ab !== "tie" ? ab : "split";
}

function report(): string {
  const pct = (n: number, d: number) => (d ? `${n}/${d}` : "–");
  const lines: string[] = [];
  const anyA = [...A.values()][0];
  const anyB = [...B.values()][0];
  const genUsage = [...A.values(), ...B.values()].flatMap((s) => [
    ...s.stage1.usage,
    ...(s.stage2 ? [...s.stage2.build1.usage, ...s.stage2.build2.usage] : []),
  ]);
  const genCost = genUsage.reduce((n, u) => n + costOf(u), 0);
  const judgeCost = judgeUsage.reduce((n, u) => n + costOf(u), 0) + (priorJudgeCost ?? 0);
  const tok = (us: Usage[]) => ({
    input: us.reduce((n, u) => n + u.input, 0),
    cacheWrite: us.reduce((n, u) => n + u.cacheWrite, 0),
    cacheRead: us.reduce((n, u) => n + u.cacheRead, 0),
    output: us.reduce((n, u) => n + u.output, 0),
  });
  const gt = tok(genUsage);
  const jt = tok(judgeUsage);
  const s2any = [...B.values(), ...A.values()].find((s) => s.stage2)?.stage2;

  lines.push(`# Quest idea in the world: A/B eval`);
  lines.push("");
  lines.push(`## Setup`);
  lines.push("");
  lines.push(`- Arm A: origin/master \`${anyA?.sha.slice(0, 9)}\`. Arm B: this branch \`${anyB?.sha.slice(0, 9)}\` (outputs in \`${args.b}/\`). Each arm rendered its prompts from its own checkout.`);
  lines.push(`- Stage 1 (Propose a Quest chat): \`${anyB?.stage1.model}\`, effort \`${anyB?.stage1.effort}\`, max_tokens ${anyB?.stage1.maxTokens}, tool_choice auto with parallel tools off, server-side refusal fallback "default" (lib/tutorModel tutorRuntime, as /session-stream reads it).`);
  if (s2any) lines.push(`- Stage 2 (app builder, approved Quest): \`${s2any.build1.model}\`, effort \`${s2any.build1.effort}\`, max_tokens ${s2any.build1.maxTokens}. Turn 1 is the build-first kickoff (scholarBuildKickoffInstruction); turn 2 the scenario's follow-up.`);
  lines.push(`- Judge: \`${JUDGE_MODEL}\`, effort \`${args.effort}\`, blind pairwise in both orders, separate calls per stage. A pair is a win only when both orders agree; anything else is a split.`);
  lines.push(`- Samples: ${keys.length} scenario-samples per arm. Platform: BunnyPad (native).`);
  lines.push(`- Tokens, generation (both arms): input ${gt.input.toLocaleString()}, cache write ${gt.cacheWrite.toLocaleString()}, cache read ${gt.cacheRead.toLocaleString()}, output ${gt.output.toLocaleString()} → $${genCost.toFixed(2)}.`);
  lines.push(`- Tokens, judge${priorJudgeCost ? " (this run; earlier runs' cost added to the total)" : ""}: input ${jt.input.toLocaleString()}, output ${jt.output.toLocaleString()} → $${judgeCost.toFixed(2)}. Total ≈ $${(genCost + judgeCost).toFixed(2)}.`);
  lines.push("");

  // Totals
  const outcomes = (stage: 1 | 2) => {
    const c = { A: 0, B: 0, split: 0, n: 0 };
    for (const key of keys) {
      const o = pairOutcome(key, stage);
      if (!o) continue;
      c.n++;
      c[o]++;
    }
    return c;
  };
  const t1 = outcomes(1);
  const t2 = outcomes(2);
  lines.push(`## Totals`);
  lines.push("");
  lines.push(markdownTable(["Stage", "Pairs judged", "A (master) wins", "B (branch) wins", "Split"], [
    ["1 proposal reply", t1.n, t1.A, t1.B, t1.split],
    ["2 builder", t2.n, t2.A, t2.B, t2.split],
  ]));
  lines.push("");

  // Per scenario
  lines.push(`## Per scenario`);
  lines.push("");
  const rows: (string | number)[][] = [];
  for (const sc of scenarioOrder) {
    const ks = keys.filter((k) => k.startsWith(`${sc}.`));
    if (!ks.length) continue;
    const w = (stage: 1 | 2) => {
      const c = { A: 0, B: 0, split: 0 };
      let n = 0;
      for (const k of ks) {
        const o = pairOutcome(k, stage);
        if (o) {
          c[o]++;
          n++;
        }
      }
      return n ? `${c.A}/${c.B}/${c.split}` : "–";
    };
    for (const arm of ["A", "B"] as const) {
      const ss = ks.map((k) => (arm === "A" ? A : B).get(k)).filter(Boolean) as Sample[];
      const m1 = ss.map(stage1Metrics);
      const m2 = ss.map(stage2Metrics).filter(Boolean) as NonNullable<ReturnType<typeof stage2Metrics>>[];
      const j1 = ks.flatMap((k) => (["AB", "BA"] as const).map((o) => armScores(judged[`${k}|1|${o}`], o, arm))).filter(Boolean) as Record<string, unknown>[];
      const j2 = ks.flatMap((k) => (["AB", "BA"] as const).map((o) => armScores(judged[`${k}|2|${o}`], o, arm))).filter(Boolean) as Record<string, unknown>[];
      const count = (xs: Record<string, unknown>[], f: (x: Record<string, unknown>) => boolean) => pct(xs.filter(f).length, xs.length);
      rows.push([
        arm === "A" ? `**${sc}**` : "",
        arm,
        arm === "A" ? w(1) : "",
        arm === "A" ? w(2) : "",
        pct(m1.filter((m) => m.card).length, m1.length),
        pct(m1.filter((m) => m.practiceMission).length, m1.filter((m) => m.card).length),
        fmt(mean(m1.map((m) => m.words)), 0),
        pct(m1.filter((m) => m.whatIf).length, m1.length),
        `${m1.filter((m) => m.narrationRegex).length}/${m1.length} · ${count(j1, (x) => x.narrates_or_calls_quiz === true)}`,
        count(j1, (x) => x.in_world_offer === "good"),
        pct(m2.filter((m) => m.answerBox1).length, m2.length),
        count(j2, (x) => x.subject_in_first_build === "mechanic" || x.subject_in_first_build === "both"),
        count(j2, (x) => x.first_question === "world"),
        count(j2, (x) => x.first_question === "settings"),
        count(j2, (x) => x.scenario_check === true),
      ]);
    }
  }
  lines.push(markdownTable([
    "Scenario", "Arm", "S1 wins A/B/split", "S2 wins A/B/split",
    "Card shown", "Mission says practice/quiz", "S1 words (mean)", "\"What if\"",
    "Narration: regex · judge", "Judge: good in-world offer",
    "Build 1 answer box (heuristic)", "Judge: subject is a mechanic", "Judge: 1st q about world", "Judge: 1st q about settings", "Judge: scenario check passed",
  ], rows));
  lines.push("");
  lines.push(`Judge columns count verdicts, two per pair (one per order), so 3 pairs give /6. "Narration" regex = the reply uses "quiz", the scholar's first name, or "they/he/she wants…".`);
  lines.push("");

  // Examples
  lines.push(`## Examples`);
  lines.push("");
  for (const arm of ["A", "B"] as const) {
    const m = arm === "A" ? A : B;
    lines.push(`### Arm ${arm}`);
    lines.push("");
    for (const key of ["cat-school.s1", "glass-bridge.s1", "story-only.s1"]) {
      const s = m.get(key);
      if (!s) continue;
      const reply = s.stage1.steps.map((x) => x.text.trim()).filter(Boolean).join(" ");
      lines.push(`- **${key}** stage 1: "${reply}" — mission: ${s.card ? `"${s.card.mission}"` : "(no card)"}`);
      if (s.stage2) lines.push(`  - build 1: "${s.stage2.build1.visibleText.trim()}"\n  - build 2: "${s.stage2.build2.visibleText.trim()}"`);
    }
    lines.push("");
  }

  // Verdict reasons
  lines.push(`## Judge reasons, every pair`);
  lines.push("");
  for (const key of keys) {
    for (const stage of [1, 2] as const) {
      const ab = judged[`${key}|${stage}|AB`];
      const ba = judged[`${key}|${stage}|BA`];
      if (!ab && !ba) continue;
      lines.push(`- **${key}** stage ${stage} → ${pairOutcome(key, stage) ?? "?"} · A-first: ${preferredArm(ab, "AB")} (${ab?.reason ?? "–"}) · B-first: ${preferredArm(ba, "BA")} (${ba?.reason ?? "–"})`);
    }
  }
  lines.push("");

  // Raw per sample
  lines.push(`## Every sample`);
  lines.push("");
  for (const key of keys) {
    for (const arm of ["A", "B"] as const) {
      const s = (arm === "A" ? A : B).get(key);
      if (!s) continue;
      const m1 = stage1Metrics(s);
      const m2 = stage2Metrics(s);
      lines.push(`### ${key} · arm ${arm}`);
      lines.push("");
      lines.push("```");
      lines.push(stage1Transcript(s).split("--- the reply being judged ---")[1].trim());
      lines.push("```");
      lines.push(`metrics: ${JSON.stringify(m1)}`);
      if (s.stage2 && m2) {
        lines.push("");
        lines.push(`build 1 (${s.stage2.build1.toolCalls.map((c) => c.name).join(", ") || "no tools"}): ${s.stage2.build1.visibleText.trim()}`);
        lines.push("");
        lines.push(`build 2 (${s.stage2.build2.toolCalls.map((c) => c.name).join(", ") || "no tools"}): ${s.stage2.build2.visibleText.trim()}`);
        lines.push("");
        lines.push(`metrics: ${JSON.stringify(m2)}`);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

let priorJudgeCost: number | null = null;

async function main() {
  console.error(`${keys.length} scenario-samples; ${jobs.length} judge calls (${jobs.filter((j) => !judged[jobKey(j)]).length} to run)`);
  const COST = join(OUT, `judge-cost${suffix}.json`);
  priorJudgeCost = existsSync(COST) && !args.rejudge ? JSON.parse(readFileSync(COST, "utf8")).usd : null;
  await runPool(jobs, runJob, { concurrency: args.concurrency });
  writeFileSync(JUDGED, JSON.stringify(judged, null, 2));
  const thisRun = judgeUsage.reduce((n, u) => n + costOf(u), 0);
  writeFileSync(COST, JSON.stringify({ usd: (priorJudgeCost ?? 0) + thisRun }));
  writeFileSync(join(OUT, `report${suffix}.md`), report());
  console.error(`wrote ${join(OUT, `report${suffix}.md`)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
