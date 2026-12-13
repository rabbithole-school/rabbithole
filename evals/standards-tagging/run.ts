/**
 * Standards-tagging eval: score a tagger's NGSS tags (and, for comparison, a
 * crosscutting-concept reader) against hand-checked labels on real notes.
 *
 *   npx tsx evals/standards-tagging/run.ts agree                 # how often the two label sets agree
 *   npx tsx evals/standards-tagging/run.ts live                  # the tags in prod today
 *   npx tsx evals/standards-tagging/run.ts new [--model id] [--effort low|medium|high]
 *   npx tsx evals/standards-tagging/run.ts ccc [--model id]      # crosscutting concepts + band
 *   npx tsx evals/standards-tagging/run.ts audit <run> … --set all  # saved --set all runs against data/audit.json
 *
 * Inputs are in data/ (gitignored, from fetch-notes.mjs and the labelers);
 * "new" imports the shipped prompt from convex/lib/ngssTagging.ts, so it
 * scores what runs in prod. Needs ANTHROPIC_API_KEY for new/ccc.
 */
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import {
  NGSS_TAG_BATCH,
  NGSS_TAG_EFFORT,
  NGSS_TAG_MAX_TOKENS,
  NGSS_TAG_MODEL,
  NGSS_TAG_TOOL,
  NGSS_TAG_TOOL_NAME,
  ngssSystemText,
  ngssUserMessage,
  parseNgssTags,
  type NgssNote,
} from "../../convex/lib/ngssTagging";
import { NGSS_K8 } from "../../convex/lib/ngssK8";
import { expectedBloomForStandard, fourStop } from "../../convex/lib/bloomRigor";

const here = __dirname;
const data = (f: string) => path.join(here, "data", f);
const outDir = path.join(here, "out");
const readJson = <T>(f: string): T => JSON.parse(fs.readFileSync(f, "utf8")) as T;

type Note = NgssNote & { liveNgss: string[]; evidenceType: string | null };
type Ccc = { c: string; band: string };
type Label = { pe: string[]; near: string[]; ccc: Ccc[] };

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
// --set holdout scores the holdout sample; --set all tags every candidate note
// (no labels: for before/after counts, not scoring).
const set = flag("set") ?? "main";
const prefix = set === "main" ? "" : `${set}-`;
const notesRaw = readJson<Note[]>(data(set === "all" ? "all-notes.json" : `${prefix}notes.json`));
const idMap: Record<string, string> =
  set === "all" ? Object.fromEntries(notesRaw.map((n) => [n.id, n.id])) : readJson(data(`${prefix}id-map.json`));
const shortOf = new Map(Object.entries(idMap).map(([k, v]) => [v, k]));
// Notes keyed by their short label id (n001…), which the labels and prompts use.
const notes: Note[] = notesRaw.map((n) => ({ ...n, id: shortOf.get(n.id)! }));
const desc = new Map(NGSS_K8.map((e) => [e.code, e.expectation]));

const mode = args[0];

function goldLabels(): Record<string, Label> | null {
  if (set === "all") return null;
  const f = [`${prefix}labels.json`, `${prefix}labels-A.json`].find((x) => fs.existsSync(data(x)));
  if (!f) return null;
  if (!f.endsWith("labels.json") || f.endsWith("-A.json")) console.warn(`(no labels.json yet: scoring against ${f})`);
  return readJson<Record<string, Label>>(data(f));
}

/** Would this tag count as "met" on the Skills page? */
const countsAsMet = (code: string, level: number) => {
  const d = desc.get(code);
  if (!d) return false;
  const s = fourStop(level, expectedBloomForStandard(d));
  return s === "met" || s === "beyond";
};

function scorePe(pred: Map<string, string[]>, gold: Record<string, Label>, title: string) {
  let right = 0, near = 0, wrong = 0, wrongMet = 0, goldTotal = 0, found = 0, fpNotes = 0, emptyGold = 0;
  let goldNotes = 0, notesFound = 0;
  const misses: string[] = [];
  for (const n of notes) {
    const g = gold[n.id];
    if (!g) continue;
    const p = pred.get(n.id) ?? [];
    goldTotal += g.pe.length;
    if (g.pe.length === 0) {
      emptyGold++;
      if (p.length > 0) fpNotes++;
    }
    for (const code of p) {
      if (g.pe.includes(code)) right++;
      else {
        if (g.near.includes(code)) near++;
        else wrong++;
        if (countsAsMet(code, n.masteryLevel)) wrongMet++;
        misses.push(`${n.id} ${code} ← ${n.conceptLabel}`);
      }
    }
    found += g.pe.filter((c) => p.includes(c)).length;
    if (g.pe.length > 0) {
      goldNotes++;
      if (g.pe.some((c) => p.includes(c))) notesFound++;
    }
  }
  const tags = right + near + wrong;
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "–");
  const lines = [
    `## ${title}`,
    "",
    `| tags | right | near miss | wrong | precision | notes found | codes found | wrong tags counted as met | notes with no gold tag that got one |`,
    `|---|---|---|---|---|---|---|---|---|`,
    `| ${tags} | ${right} | ${near} | ${wrong} | ${pct(right, tags)} | ${pct(notesFound, goldNotes)} (${notesFound}/${goldNotes}) | ${pct(found, goldTotal)} (${found}/${goldTotal}) | ${wrongMet} | ${fpNotes} of ${emptyGold} |`,
    "",
    "Tags that aren't right:",
    ...misses.map((m) => `- ${m}`),
    "",
  ];
  return lines.join("\n");
}

function writeReport(name: string, text: string) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${name}.md`), text);
  console.log(text.split("Tags that aren't right:")[0]);
  console.log(`(full report: out/${name}.md)`);
}

/** Run fn over items, at most `width` at a time, keeping order. */
async function pool<T, R>(items: T[], fn: (item: T) => Promise<R>, width = 6): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };
process.on("exit", () => {
  if (usage.input_tokens + usage.cache_read_input_tokens > 0) console.log("usage", JSON.stringify(usage));
});

async function callTool(client: Anthropic, req: {
  model: string; effort?: string; system: string; user: string; tool: object; toolName: string;
}): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const params: Record<string, unknown> = {
      model: req.model,
      max_tokens: NGSS_TAG_MAX_TOKENS,
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      tools: [req.tool],
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: attempt === 0 ? req.user : `${req.user}\n\nPlease answer by calling ${req.toolName}.` }],
    };
    if (req.effort) params.output_config = { effort: req.effort };
    const res = await client.messages.create(params as unknown as Anthropic.MessageCreateParamsNonStreaming);
    const u = res.usage as unknown as Record<string, number | null>;
    for (const k of Object.keys(usage) as (keyof typeof usage)[]) usage[k] += u[k] ?? 0;
    const block = res.content.find((b) => b.type === "tool_use" && b.name === req.toolName);
    if (block && block.type === "tool_use" && res.stop_reason !== "max_tokens") return block.input;
    console.warn(`no ${req.toolName} call (attempt ${attempt + 1}, stop ${res.stop_reason})`);
  }
  return null;
}

async function runNew() {
  const model = flag("model") ?? NGSS_TAG_MODEL;
  const effortFlag = flag("effort") ?? NGSS_TAG_EFFORT;
  const effort = effortFlag === "none" ? undefined : effortFlag;
  const client = new Anthropic();
  const system = ngssSystemText();
  const pred = new Map<string, string[]>();
  const batches: Note[][] = [];
  for (let i = 0; i < notes.length; i += NGSS_TAG_BATCH) batches.push(notes.slice(i, i + NGSS_TAG_BATCH));
  const results = await pool(batches, (b) =>
    callTool(client, { model, effort, system, user: ngssUserMessage(b), tool: NGSS_TAG_TOOL, toolName: NGSS_TAG_TOOL_NAME })
      .then((input) => parseNgssTags(input, new Set(b.map((n) => n.id)))),
  );
  for (const r of results) for (const [k, v] of r) pred.set(k, v);
  const name = `${prefix}new-${model}-${effortFlag}`;
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(Object.fromEntries(pred), null, 1));
  const gold = goldLabels();
  if (gold) writeReport(name, scorePe(pred, gold, `New tagger: ${model}, effort ${effortFlag}`));
  else console.log(`saved out/${name}.json; no labels yet to score against`);
}

function runLive() {
  const pred = new Map(notes.map((n) => [n.id, n.liveNgss]));
  const gold = goldLabels();
  if (!gold) return console.log("no labels yet");
  writeReport(`${prefix}live`, scorePe(pred, gold, "Tags in prod today"));
}

// ── crosscutting concepts ────────────────────────────────────────────────────

const CCC_NAMES = [
  "Patterns", "Cause and effect", "Scale, proportion, and quantity", "Systems and system models",
  "Energy and matter", "Structure and function", "Stability and change",
];
const BANDS = ["K-2", "3-5", "6-8", "9-12"];
const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
const cccKey = (s: string) => CCC_NAMES.find((n) => norm(s).startsWith(norm(n).slice(0, 8))) ?? s;

const CCC_TOOL = {
  name: "record_crosscutting_concepts",
  description: "Record, for each note, the crosscutting concepts the child uses and the band their reasoning reaches.",
  strict: true,
  input_schema: {
    type: "object" as const, additionalProperties: false, required: ["notes"],
    properties: {
      notes: {
        type: "array" as const,
        items: {
          type: "object" as const, additionalProperties: false, required: ["noteId", "concepts"],
          properties: {
            noteId: { type: "string" as const },
            concepts: {
              type: "array" as const,
              items: {
                type: "object" as const, additionalProperties: false, required: ["concept", "band", "evidence"],
                properties: {
                  concept: { type: "string" as const, enum: CCC_NAMES },
                  band: { type: "string" as const, enum: BANDS },
                  evidence: { type: "string" as const },
                },
              },
            },
          },
        },
      },
    },
  },
};

async function runCcc() {
  const model = flag("model") ?? NGSS_TAG_MODEL;
  const client = new Anthropic();
  const list = fs.readFileSync(data("ccc-list.txt"), "utf8");
  const system = `You read short notes about a gifted elementary child's learning and record which NGSS crosscutting concepts the CHILD is visibly using in their own reasoning, and the highest grade band whose description that reasoning matches. The topic alone isn't enough: a note about an ecosystem doesn't show "Systems and system models" unless the child reasons about parts and interactions. Quote the words that show each concept. Most notes show none or one.\n\n${list}`;
  const pred = new Map<string, Ccc[]>();
  const batches: Note[][] = [];
  for (let i = 0; i < notes.length; i += NGSS_TAG_BATCH) batches.push(notes.slice(i, i + NGSS_TAG_BATCH));
  await pool(batches, async (b) => {
    const user = `## Notes\n\n${b.map((n) => `- [${n.id}] ${n.conceptLabel} (${n.domain}, Bloom ${n.masteryLevel.toFixed(1)}): ${n.evidenceSummary}`).join("\n")}\n\nRecord every note by calling ${CCC_TOOL.name}.`;
    const input = (await callTool(client, { model, effort: NGSS_TAG_EFFORT, system, user, tool: CCC_TOOL, toolName: CCC_TOOL.name })) as { notes?: Array<{ noteId: string; concepts: Array<{ concept: string; band: string; evidence: string }> }> } | null;
    for (const n of input?.notes ?? []) pred.set(n.noteId, n.concepts.filter((c) => c.evidence.trim()).map((c) => ({ c: c.concept, band: c.band })));
  });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${prefix}ccc-${model}.json`), JSON.stringify(Object.fromEntries(pred), null, 1));
  const gold = goldLabels();
  if (!gold) return console.log(`saved out/ccc-${model}.json; no labels yet`);
  writeReport(`${prefix}ccc-${model}`, `## Crosscutting-concept reader: ${model}\n\n${compareCcc(gold, Object.fromEntries(pred))}\n`);
}

/** Concept-level agreement between two readings (a is treated as the reference). */
function compareCcc(a: Record<string, { ccc: Ccc[] }>, b: Record<string, Ccc[] | { ccc: Ccc[] }>) {
  let both = 0, onlyA = 0, onlyB = 0, bandSame = 0, bandOff1 = 0;
  for (const id of Object.keys(a)) {
    const ca = new Map(a[id].ccc.map((x) => [cccKey(x.c), x.band]));
    const rb = b[id];
    const cb = new Map((Array.isArray(rb) ? rb : rb?.ccc ?? []).map((x) => [cccKey(x.c), x.band]));
    for (const [k, band] of ca) {
      if (cb.has(k)) {
        both++;
        const d = Math.abs(BANDS.indexOf(band) - BANDS.indexOf(cb.get(k)!));
        if (d === 0) bandSame++;
        else if (d === 1) bandOff1++;
      } else onlyA++;
    }
    for (const k of cb.keys()) if (!ca.has(k)) onlyB++;
  }
  const f1 = both ? (2 * both) / (2 * both + onlyA + onlyB) : 0;
  return `| concepts both found | only first | only second | agreement (F1) | same band, when both found | one band apart |\n|---|---|---|---|---|---|\n| ${both} | ${onlyA} | ${onlyB} | ${f1.toFixed(2)} | ${bandSame} of ${both} | ${bandOff1} |`;
}

function runAgree() {
  const A = readJson<Record<string, Label>>(data(`${prefix}labels-A.json`));
  const B = readJson<Record<string, Label>>(data(`${prefix}labels-B.json`));
  let same = 0, both = 0, onlyA = 0, onlyB = 0, aAny = 0, bAny = 0, aCcc = 0, bCcc = 0;
  const diffs: string[] = [];
  for (const id of Object.keys(A)) {
    const a = new Set(A[id].pe), b = new Set(B[id]?.pe ?? []);
    if (a.size) aAny++;
    if (b.size) bAny++;
    if (A[id].ccc.length) aCcc++;
    if (B[id]?.ccc.length) bCcc++;
    const eq = a.size === b.size && [...a].every((x) => b.has(x));
    if (eq) same++;
    else diffs.push(`${id}: A ${[...a].join(",") || "–"} · B ${[...b].join(",") || "–"}`);
    for (const x of a) {
      if (b.has(x)) both++;
      else onlyA++;
    }
    for (const x of b) if (!a.has(x)) onlyB++;
  }
  const f1 = (2 * both) / (2 * both + onlyA + onlyB);
  const text = [
    "## How often the two label sets agree",
    "",
    `Expectations: same set on ${same} of ${Object.keys(A).length} notes; code-level agreement (F1) ${f1.toFixed(2)} (${both} shared, ${onlyA} only A, ${onlyB} only B). Notes with any code: A ${aAny}, B ${bAny}.`,
    "",
    `Crosscutting concepts: notes with any concept: A ${aCcc}, B ${bCcc}.`,
    "",
    compareCcc(A, B),
    "",
    "Notes where the expectation labels differ:",
    ...diffs.map((d) => `- ${d}`),
    "",
  ].join("\n");
  writeReport(`${prefix}agree`, text);
}

/** Re-score a saved run (out/<name>.json) without calling the model. */
function runScore(name: string) {
  const saved = readJson<Record<string, string[]>>(path.join(outDir, `${name}.json`));
  const gold = goldLabels();
  if (!gold) return console.log("no labels yet");
  writeReport(name, scorePe(new Map(Object.entries(saved)), gold, `Saved run: ${name}`));
}

/**
 * Score saved `--set all` runs (out/<run>.json) against an audit of the tags in
 * prod: data/audit.json lists every audited tag as { noteId, code, v }, where v
 * is "fits", "borderline" or "off". A rerun of the same prompt moves many good
 * tags to a neighbouring code, so the count that shows hidden work is the notes
 * with a good tag that a run leaves with no tag at all.
 */
function runAudit(names: string[]) {
  const audit = readJson<{ noteId: string; code: string; v: "fits" | "borderline" | "off" }[]>(data("audit.json"));
  const goodNotes = new Set(audit.filter((a) => a.v === "fits").map((a) => a.noteId));
  const rows = names.map((name) => {
    const run = readJson<Record<string, string[]>>(path.join(outDir, `${name}.json`));
    const kept = { fits: 0, borderline: 0, off: 0 };
    for (const a of audit) if (run[a.noteId]?.includes(a.code)) kept[a.v] += 1;
    const share = kept.fits / Math.max(1, kept.fits + kept.borderline + kept.off);
    const untagged = [...goodNotes].filter((id) => !(run[id]?.length)).length;
    const tags = Object.values(run).reduce((n, codes) => n + codes.length, 0);
    return `| ${name} | ${tags} | ${kept.fits} | ${kept.borderline} | ${kept.off} | ${(share * 100).toFixed(1)}% | ${untagged} |`;
  });
  const total = (v: string) => audit.filter((a) => a.v === v).length;
  const text = [
    `## Against the audit (${total("fits")} good, ${total("borderline")} borderline, ${total("off")} wrong tags; ${goodNotes.size} notes with a good tag)`,
    "",
    "| Run | Tags | Good kept | Borderline kept | Wrong kept | Good share | Good-tag notes left untagged |",
    "|---|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
  writeReport("audit", `${text}\n`);
}

async function main() {
  if (mode === "score") runScore(args[1]);
  else if (mode === "live") runLive();
  else if (mode === "new") await runNew();
  else if (mode === "ccc") await runCcc();
  else if (mode === "agree") runAgree();
  else if (mode === "audit") runAudit(args.slice(1).filter((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--")));
  else console.error("usage: run.ts agree | live | new [--model id] [--effort e] | ccc [--model id] | audit <run> … --set all");
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
