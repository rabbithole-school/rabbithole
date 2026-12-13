/**
 * Pull a handful of DIVERSE real transcripts from PROD for the observer-redesign
 * spot eval. READ-ONLY, via the `claude-readonly` teacher service account over
 * HTTPS (the sanctioned quality-eval path — see
 * .agents/skills/prod-data-access/SKILL.md). Calls QUERIES ONLY.
 *
 * Run (creds sourced from outside any repo, never printed):
 *   set -a; source ~/.claude/rabbithole-prod.env; set +a
 *   node evals/observer-redesign/fetch-transcripts.mjs
 *
 * Writes evals/observer-redesign/data/transcripts.json (gitignored).
 */
import { ConvexHttpClient } from "convex/browser";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const URL = process.env.RABBITHOLE_PROD_URL;
const USER = process.env.RABBITHOLE_PROD_USERNAME;
const PASS = process.env.RABBITHOLE_PROD_PASSWORD;
if (!URL || !USER || !PASS) {
  console.error("Missing RABBITHOLE_PROD_* env. Did you `source ~/.claude/rabbithole-prod.env`?");
  process.exit(1);
}

const TARGET = 8;        // transcripts to keep
const MIN_MESSAGES = 8;  // skip thin sessions
const MAX_FETCH = 16;    // cap prod getWithMessages calls

const c = new ConvexHttpClient(URL);

// Round-robin across units for subject diversity.
function diversify(candidates) {
  const byUnit = new Map();
  for (const x of candidates) {
    const k = x.unitTitle ?? "(none)";
    if (!byUnit.has(k)) byUnit.set(k, []);
    byUnit.get(k).push(x);
  }
  const queues = [...byUnit.values()];
  const out = [];
  let any = true;
  while (any) {
    any = false;
    for (const q of queues) {
      if (q.length) { out.push(q.shift()); any = true; }
    }
  }
  return out;
}

async function main() {
  const { tokens } = await c.action("auth:signIn", {
    provider: "password",
    params: { email: `${USER}@local`, password: PASS, flow: "signIn" },
  });
  c.setAuth(tokens.token);
  console.error("[fetch] signed in as service account");

  // The caller's own school only: the roster, then each scholar's live
  // sessions. Both reads are tenant-checked server-side.
  const roster = await c.query("users:listScholars", {});
  const unique = [];
  for (const scholar of roster) {
    if (!scholar.sessionCount) continue;
    let sessions;
    try {
      sessions = await c.query("sessions:list", { userId: scholar.id });
    } catch (e) {
      // e.g. a roster scholar with no school membership: skip, don't abort.
      console.error(`  skip scholar ${String(scholar.id).slice(0, 8)}: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    for (const s of sessions) {
      unique.push({ sessionId: s.id, name: scholar.name ?? null, sessionTitle: s.title, unitTitle: s.unitTitle ?? null });
    }
  }
  console.error(`[fetch] ${unique.length} candidate sessions across ${new Set(unique.map((u) => u.unitTitle)).size} units`);

  const ordered = diversify(unique).slice(0, MAX_FETCH);
  const out = [];
  for (const cand of ordered) {
    if (out.length >= TARGET) break;
    try {
      const data = await c.query("sessions:getWithMessages", { id: cand.sessionId });
      const transcript = (data.messages ?? [])
        .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
        .map((m) => ({ role: m.role, content: m.content }));
      if (transcript.length < MIN_MESSAGES) {
        console.error(`  skip ${cand.sessionId.slice(0, 8)} (${transcript.length} msgs)`);
        continue;
      }
      out.push({
        sessionId: cand.sessionId,
        title: data.session?.title ?? cand.sessionTitle,
        scholarName: cand.name,
        unitTitle: cand.unitTitle,
        transcript,
      });
      console.error(`  keep ${cand.sessionId.slice(0, 8)} "${cand.sessionTitle}" — ${transcript.length} msgs (${cand.unitTitle ?? "no unit"})`);
    } catch (e) {
      console.error(`  err  ${cand.sessionId.slice(0, 8)}: ${e instanceof Error ? e.message : e}`);
    }
  }

  out.sort((a, b) => b.transcript.length - a.transcript.length);
  mkdirSync(join(HERE, "data"), { recursive: true });
  writeFileSync(join(HERE, "data", "transcripts.json"), JSON.stringify(out, null, 2));
  console.error(`\n[fetch] wrote ${out.length} transcripts → data/transcripts.json`);
}

main().catch((e) => { console.error(e); process.exit(1); });
