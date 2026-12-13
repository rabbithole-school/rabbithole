"use node";

/**
 * Score one scholar's competencies in a framework (shared/competencyFrameworks.ts).
 *
 *   gather evidence → skip if unchanged → FIT CHECK (one call, open
 *   questions only) → per competency with >= MIN_FIT_PIECES fit pieces,
 *   three independent PLACEMENT calls → median → with >= MIN_SUGGESTION_TAKES
 *   filed Decibel meter takes, one ORAL call suggesting ratings for the
 *   suggested parts → recordPass (supersedes the previous rows it replaces).
 *
 * Stability (lib/competencyCarry.ts): a fit verdict is decided once per
 * (piece, competency) and reused while the piece's content and that
 * competency's fit rubric are unchanged; a competency whose fit pieces and
 * placement rubric match its current row keeps that row with no placement
 * call, and suggestions on unchanged takes are kept the same way. So a
 * framework-version bump re-asks only what the bump actually changed.
 * `force` re-places and re-suggests everything; it never re-judges fit.
 * `rejudgeFit` (internal only) forgets the stored verdicts and asks again.
 *
 * Fewer fit pieces is `no_data` with a reason, never a low number. Runs when a
 * teacher asks (competencyScores.requestScore), monthly for every enrolled
 * scholar (convex/competencyScoringCron.ts), or by hand. A failure part-way
 * writes nothing, so the previous pass stays current.
 */

import { v } from "convex/values";
import type Anthropic from "@anthropic-ai/sdk";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { COMPETENCY_FIT_MODEL, COMPETENCY_ORAL_MODEL, COMPETENCY_SCORER_MODEL } from "./lib/models";
import { ROLES } from "./lib/roles";
import { recordAnthropicUsage } from "./usage";
import {
  FIT_TOOL,
  FIT_TOOL_NAME,
  ORAL_TOOL_NAME,
  buildOralSystemPrompt,
  buildOralUserMessage,
  oralTool,
  parseOralReply,
  PLACEMENT_TOOL,
  PLACEMENT_TOOL_NAME,
  buildFitSystemPrompt,
  buildFitUserMessage,
  buildPlacementSystemPrompt,
  buildPlacementUserMessage,
  fitRubricText,
  parseFitReply,
  placementRubricText,
  type FitQuestion,
  parsePlacementReply,
  type Placement,
} from "./lib/competencyPrompts";
import {
  MIN_SUGGESTION_TAKES,
  frameworkFor,
  scoredCompetencies,
  suggestedCompetencies,
  type Competency,
  type CompetencyRating,
} from "../shared/competencyFrameworks";
import { medianHalfGrade, medianRunIndex } from "../shared/competencyLevels";
import {
  fingerprint,
  pieceContentHash,
  pieceKeyOf,
  takesPartOf,
  type EvidencePiece,
} from "./lib/competencyEvidence";
import { keepsRow, planFit, type StoredVerdict } from "./lib/competencyCarry";

/** A competency is placed only on at least this many fit pieces. */
export const MIN_FIT_PIECES = 2;
/** Independent placement runs per competency; the median is stored. */
export const PLACEMENT_RUNS = 3;
/**
 * Most fit questions (piece × competency) one fit call carries. One call
 * once carried 100+ and nearly every answer came back "not fit"; smaller
 * calls keep each reply short and leave room under MAX_TOKENS.
 */
export const MAX_FIT_QUESTIONS_PER_CALL = 40;
/** Rounds of fit calls: the first, then one retry for what went unanswered. */
const FIT_ROUNDS = 2;
/** Model calls in flight at once. */
const CONCURRENCY = 6;
/** Opus/Sonnet 5.5 think on every call and bill it against max_tokens. */
const MAX_TOKENS = 16000;
const FIT_EFFORT = "medium" as const;
const ORAL_EFFORT = "medium" as const;
const SCORER_EFFORT = "high" as const;
const USAGE_SOURCE = "competency-score";

type ScoreRow = {
  competency: string;
  status: "level" | "no_data" | "suggestion";
  suggestedRating?: CompetencyRating;
  level?: number;
  low?: number;
  high?: number;
  runs?: number[];
  strengths: { point: string; quote: string; refId?: string }[];
  weaknesses: { point: string; quote: string }[];
  rationale?: string;
  notElicited: string[];
  noDataReason?: "no_pieces" | "too_few_pieces" | "not_elicited";
  pieces: ScorePiece[];
  rubricHash?: string;
  model: string;
};

type ScorePiece = {
  kind: Doc<"competencyScores">["pieces"][number]["kind"];
  refId: string;
  sessionId?: Id<"sessions">;
  title: string;
  date: number;
  contentHash?: string;
};

type ScoreResult =
  | { status: "skipped"; reason: string }
  | { status: "failed"; reason: string; calls: number }
  | {
      status: "scored";
      calls: number;
      /** Fit questions sent to the model (piece × competency pairs). */
      fitQuestions: number;
      /** Fit questions still unanswered after every round; never stored as verdicts. */
      unanswered: number;
      /** Competencies left exactly as they were because a fit question went unanswered. */
      held: number;
      /** Current rows kept as they are (no placement or oral call). */
      kept: number;
      levels: Record<string, number | null>;
      suggestions: Record<string, CompetencyRating>;
    };

/** Run `tasks` with at most `limit` in flight; results in input order. */
async function pool<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, async () => {
      while (next < tasks.length) {
        const i = next++;
        results[i] = await tasks[i]();
      }
    }),
  );
  return results;
}

/**
 * One strict-tool call with `tool_choice: auto` (both 5.5 models reject a
 * forced choice). When no tool call comes back, ask once more, naming the tool.
 */
async function callTool(
  ctx: ActionCtx,
  anthropic: Anthropic,
  institutionId: Id<"institutions"> | null,
  counter: { calls: number },
  req: {
    model: string;
    effort: "medium" | "high";
    system: string;
    user: string;
    tool: typeof FIT_TOOL | typeof PLACEMENT_TOOL | ReturnType<typeof oralTool>;
    toolName: string;
  },
): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    counter.calls += 1;
    const response = await anthropic.messages.create({
      model: req.model,
      max_tokens: MAX_TOKENS,
      output_config: { effort: req.effort },
      system: req.system,
      tools: [req.tool as unknown as Anthropic.Tool],
      tool_choice: { type: "auto" },
      messages: [
        {
          role: "user",
          content: attempt === 0 ? req.user : `${req.user}\n\nPlease answer by calling ${req.toolName}.`,
        },
      ],
    } as Anthropic.MessageCreateParamsNonStreaming);
    await recordAnthropicUsage(ctx, {
      source: USAGE_SOURCE,
      role: ROLES.TEACHER,
      institutionId,
      model: req.model,
      usage: response.usage,
    });
    const block = response.content.find(
      (item): item is Anthropic.ToolUseBlock => item.type === "tool_use" && item.name === req.toolName,
    );
    // A reply cut off at max_tokens may carry a partial tool call: never
    // read it as an answer.
    if (block && response.stop_reason !== "max_tokens") return block.input;
    console.warn(
      `[competencyScoring] no ${req.toolName} call (attempt ${attempt + 1}, stop_reason ${response.stop_reason})`,
    );
  }
  return null;
}

const pieceRef = (p: EvidencePiece): ScorePiece => ({
  kind: p.kind,
  refId: p.refId,
  // Stored so the teacher's read can link the piece without a lookup.
  ...(p.sessionId ? { sessionId: p.sessionId as Id<"sessions"> } : {}),
  title: p.title,
  date: p.date,
  contentHash: pieceContentHash(p),
});

/** One competency's fit-verdict rubric fingerprint (model + instructions). */
const fitRubricHash = (c: Competency) => fingerprint(`${COMPETENCY_FIT_MODEL}\n${fitRubricText(c)}`);
/** One competency's placement rubric fingerprint (model, runs, instructions). */
const placementRubricHash = (c: Competency, standardsName?: string) =>
  fingerprint(`${COMPETENCY_SCORER_MODEL}\n${PLACEMENT_RUNS}\n${placementRubricText(c, standardsName)}`);

/**
 * Group open fit questions into calls of at most `size` questions: whole
 * competencies where they fit, a competency with more open pieces than
 * `size` split across calls. Each question names the verdicts that stand.
 */
export function fitBatches(
  competencies: readonly Competency[],
  open: ReadonlyMap<string, readonly string[]>,
  known: ReadonlyMap<string, ReadonlyMap<string, { fit: boolean }>>,
  pieces: readonly EvidencePiece[],
  size: number,
): FitQuestion[][] {
  const batches: FitQuestion[][] = [];
  let batch: FitQuestion[] = [];
  let count = 0;
  for (const c of competencies) {
    const ids = open.get(c.key) ?? [];
    const standing = known.get(c.key);
    const fit = pieces.filter((p) => standing?.get(p.id)?.fit === true).map((p) => p.id);
    const notFit = pieces.filter((p) => standing?.get(p.id)?.fit === false).map((p) => p.id);
    for (let at = 0; at < ids.length; ) {
      if (count >= size) {
        batches.push(batch);
        batch = [];
        count = 0;
      }
      const take = ids.slice(at, at + (size - count));
      batch.push({ competency: c, open: take, fit, notFit });
      count += take.length;
      at += take.length;
    }
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

export const scoreScholar = internalAction({
  args: {
    scholarId: v.id("users"),
    framework: v.optional(v.string()),
    force: v.optional(v.boolean()),
    // Internal escape hatch (no UI, not through requestScore): forget this
    // scholar's stored fit verdicts and seeds, ask the fit check about every
    // piece afresh, then re-place only competencies whose fit set changed
    // (every one with `force`). Sticky verdicts would otherwise keep a single
    // noisy verdict forever.
    rejudgeFit: v.optional(v.boolean()),
    // Testing knob: fit questions per call (default MAX_FIT_QUESTIONS_PER_CALL).
    fitBatchSize: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ScoreResult> => {
    const framework = frameworkFor(args.framework ?? "humanities");
    const nowMs = Date.now();
    const evidence = await ctx.runQuery(internal.competencyEvidence.gather, {
      scholarId: args.scholarId,
      nowMs,
      ...(framework.evidenceScope ? { scope: framework.evidenceScope } : {}),
    });
    if (!evidence) return { status: "skipped", reason: "no such scholar" };

    const current = await ctx.runQuery(internal.competencyScores.currentPass, {
      scholarId: args.scholarId,
      framework: framework.key,
    });
    if (
      !args.force &&
      !args.rejudgeFit &&
      current &&
      current.evidenceHash === evidence.evidenceHash &&
      current.frameworkVersion === framework.version
    ) {
      return { status: "skipped", reason: "evidence unchanged since the last pass" };
    }

    const competencies = scoredCompetencies(framework);
    const { pieces, takes, institutionId } = evidence;
    const force = args.force === true;
    const rejudgeFit = args.rejudgeFit === true;
    const state = await ctx.runQuery(internal.competencyScores.passState, {
      scholarId: args.scholarId,
      framework: framework.key,
    });
    const rowByKey = new Map(
      state.rows.filter((r) => r.status !== "suggestion").map((r) => [r.competency, r]),
    );
    const counter = { calls: 0 };
    const rows: ScoreRow[] = [];
    const keep: Array<{ scoreId: Id<"competencyScores">; rubricHash?: string; pieces?: ScorePiece[] }> = [];
    const keptLevels: Record<string, number | null> = {};
    const keptSuggestions: Record<string, CompetencyRating> = {};
    let fitQuestions = 0;
    let unanswered = 0;
    const hold: Id<"competencyScores">[] = [];
    const suggestedParts = suggestedCompetencies(framework);
    const wantsSuggestion = suggestedParts.length > 0 && takes.length >= MIN_SUGGESTION_TAKES;

    // Suggestions on unchanged takes under an unchanged oral rubric stand.
    // A row stored before rubric hashes stands when the takes part of the
    // pass hash is the same.
    const oralUser = wantsSuggestion
      ? buildOralUserMessage(suggestedParts, takes, evidence.gradeLevel)
      : "";
    const oralHash = fingerprint(`${COMPETENCY_ORAL_MODEL}\n${buildOralSystemPrompt()}\n${oralUser}`);
    const currentSuggestions = state.rows.filter((r) => r.status === "suggestion");
    const takesPart = takesPartOf(evidence.evidenceHash);
    const keepSuggestions =
      wantsSuggestion &&
      !force &&
      currentSuggestions.length > 0 &&
      currentSuggestions.every((r) =>
        r.rubricHash !== undefined
          ? r.rubricHash === oralHash
          : takesPart !== null && current !== null && takesPartOf(current.evidenceHash) === takesPart,
      );

    const contentHashes = new Map(pieces.map((p) => [p.id, pieceContentHash(p)]));
    const fitRubrics = new Map(competencies.map((c) => [c.key, fitRubricHash(c)]));
    // rejudgeFit: nothing stored or seeded stands, so every pair is open.
    const standingVerdicts = rejudgeFit ? [] : state.verdicts;
    const plan = planFit({
      competencies,
      pieces,
      contentHashes,
      fitRubrics,
      stored: standingVerdicts,
      currentRows: rejudgeFit ? [] : [...rowByKey.values()],
    });
    const openCount = [...plan.open.values()].reduce((n, ids) => n + ids.length, 0);
    const needsFit = pieces.length > 0 && openCount > 0;

    // Which competencies need placement depends on fit, so the key check
    // waits; a model is needed for any open fit question, a possible
    // placement, or a suggestion not kept.
    const needsModelMaybe = needsFit || pieces.length > 0 || (wantsSuggestion && !keepSuggestions);
    if (needsModelMaybe && !process.env.ANTHROPIC_API_KEY) {
      return { status: "failed", reason: "no ANTHROPIC_API_KEY", calls: 0 };
    }
    const anthropic: Anthropic | null = needsModelMaybe
      ? new (await import("@anthropic-ai/sdk")).default()
      : null;

    const keepRow = (c: Competency, fitPieces: EvidencePiece[]): boolean => {
      const row = rowByKey.get(c.key);
      const placementRubric = placementRubricHash(c, framework.standardsName);
      if (
        !row ||
        !keepsRow({ row, fitPieces, contentHashes, placementRubric, anyPieces: pieces.length > 0, force })
      ) {
        return false;
      }
      keep.push({ scoreId: row._id, rubricHash: placementRubric, pieces: fitPieces.map(pieceRef) });
      keptLevels[c.key] = row.level;
      return true;
    };

    if (pieces.length === 0 || anthropic === null) {
      for (const c of competencies) {
        if (keepRow(c, [])) continue;
        rows.push({
          competency: c.key,
          status: "no_data",
          noDataReason: "no_pieces",
          strengths: [],
          weaknesses: [],
          notElicited: [],
          pieces: [],
          rubricHash: placementRubricHash(c, framework.standardsName),
          model: COMPETENCY_SCORER_MODEL,
        });
      }
    } else {
      const notElicitedByKey = new Map<string, string[]>();

      // Step 1: only the open questions go to the model, beside the verdicts
      // that stand, in batches of at most `batchSize` questions. A question
      // the reply doesn't answer (left out, cut off, or a failed call) stays
      // open for one retry round; after that it is never stored, and its
      // competency is held exactly as it was.
      const unansweredByKey = new Map<string, Set<string>>();
      if (needsFit) {
        const batchSize = Math.max(1, Math.floor(args.fitBatchSize ?? MAX_FIT_QUESTIONS_PER_CALL));
        let remaining = new Map(competencies.map((c) => [c.key, [...(plan.open.get(c.key) ?? [])]]));
        fitQuestions = openCount;
        let answeredAny = false;
        for (let round = 0; round < FIT_ROUNDS; round++) {
          const batches = fitBatches(competencies, remaining, plan.known, pieces, batchSize);
          if (batches.length === 0) break;
          const replies = await pool(
            batches.map((questions) => async () => {
              const reply = await callTool(ctx, anthropic, institutionId, counter, {
                model: COMPETENCY_FIT_MODEL,
                effort: FIT_EFFORT,
                system: buildFitSystemPrompt(),
                user: buildFitUserMessage(framework, pieces, questions),
                tool: FIT_TOOL,
                toolName: FIT_TOOL_NAME,
              });
              return { questions, fit: parseFitReply(reply, framework, pieces) };
            }),
            CONCURRENCY,
          );
          const next = new Map<string, string[]>();
          for (const { questions, fit } of replies) {
            for (const q of questions) {
              const key = q.competency.key;
              const answered = new Set(fit?.answered[key] ?? []);
              const said = new Set(fit?.fit[key] ?? []);
              const known = plan.known.get(key)!;
              for (const id of q.open) {
                if (answered.has(id)) {
                  known.set(id, { fit: said.has(id), source: "model" });
                  answeredAny = true;
                } else {
                  next.set(key, [...(next.get(key) ?? []), id]);
                }
              }
              if (fit && fit.answered[key] !== undefined) {
                const was = notElicitedByKey.get(key) ?? [];
                notElicitedByKey.set(key, [...new Set([...was, ...(fit.notElicited[key] ?? [])])]);
              }
            }
          }
          remaining = next;
        }
        for (const [key, ids] of remaining) if (ids.length > 0) unansweredByKey.set(key, new Set(ids));
        if (!answeredAny) {
          console.error("[competencyScoring] fit check answered nothing; nothing written");
          return { status: "failed", reason: "fit check failed", calls: counter.calls };
        }
        unanswered = [...unansweredByKey.values()].reduce((n, ids) => n + ids.size, 0);
        if (unanswered > 0) {
          console.warn(`[competencyScoring] ${unanswered} fit questions unanswered; their competencies are held`);
        }
      }

      // Remember every verdict now standing (new, seeded and carried), one
      // row per piece, before any placement can fail.
      if (needsFit || plan.seeded > 0 || state.verdicts.length !== pieces.length) {
        const judgedAt = Date.now();
        const storedDocs = new Map(standingVerdicts.map((d) => [d.pieceKey, d]));
        const oldDocs = new Map(state.verdicts.map((d) => [d.pieceKey, d]));
        await ctx.runMutation(internal.competencyScores.recordFitVerdicts, {
          scholarId: args.scholarId,
          ...(institutionId ? { institutionId } : {}),
          framework: framework.key,
          at: judgedAt,
          pieces: pieces.map((p) => {
            const was = storedDocs.get(pieceKeyOf(p));
            const sameContent = was?.contentHash === contentHashes.get(p.id);
            const verdicts: StoredVerdict[] = competencies.flatMap((c) => {
              const v = plan.known.get(c.key)?.get(p.id);
              if (!v) {
                // Unanswered: keep the verdict it had, if it still applies.
                const old = oldDocs.get(pieceKeyOf(p));
                const kept =
                  old?.contentHash === contentHashes.get(p.id)
                    ? old?.verdicts.find((e) => e.competency === c.key && e.rubricHash === fitRubrics.get(c.key))
                    : undefined;
                return kept ? [kept] : [];
              }
              const prior = sameContent
                ? was?.verdicts.find((e) => e.competency === c.key && e.rubricHash === fitRubrics.get(c.key))
                : undefined;
              return [prior ?? { competency: c.key, rubricHash: fitRubrics.get(c.key)!, fit: v.fit, source: v.source, at: judgedAt }];
            });
            return { pieceKey: pieceKeyOf(p), contentHash: contentHashes.get(p.id)!, verdicts };
          }),
        });
      }

      // Step 2: three independent placements per competency with enough fit
      // whose row can't be kept.
      const placementSystem = buildPlacementSystemPrompt(framework.standardsName);
      const jobs: Array<{ key: string; run: () => Promise<Placement | null> }> = [];
      const fitPiecesByKey = new Map<string, EvidencePiece[]>();
      const placed = new Set<string>();
      for (const c of competencies) {
        const known = plan.known.get(c.key) ?? new Map();
        const fitPieces = pieces.filter((p) => known.get(p.id)?.fit === true);
        fitPiecesByKey.set(c.key, fitPieces);
        // An unanswered fit question holds the competency exactly as it was:
        // no placement, no new row, and above all a level never turns into
        // "No data" on questions nobody answered.
        if (unansweredByKey.has(c.key)) {
          const row = rowByKey.get(c.key);
          if (row) {
            hold.push(row._id);
            keptLevels[c.key] = row.level;
          }
          continue;
        }
        if (keepRow(c, fitPieces)) continue;
        placed.add(c.key);
        if (fitPieces.length < MIN_FIT_PIECES) continue;
        const user = buildPlacementUserMessage(c, fitPieces);
        for (let r = 0; r < PLACEMENT_RUNS; r++) {
          jobs.push({
            key: c.key,
            run: async () =>
              parsePlacementReply(
                await callTool(ctx, anthropic, institutionId, counter, {
                  model: COMPETENCY_SCORER_MODEL,
                  effort: SCORER_EFFORT,
                  system: placementSystem,
                  user,
                  tool: PLACEMENT_TOOL,
                  toolName: PLACEMENT_TOOL_NAME,
                }),
              ),
          });
        }
      }
      const results = await pool(
        jobs.map((job) => job.run),
        CONCURRENCY,
      );
      const runsByKey = new Map<string, Placement[]>();
      jobs.forEach((job, i) => {
        const placement = results[i];
        if (!placement) return;
        runsByKey.set(job.key, [...(runsByKey.get(job.key) ?? []), placement]);
      });

      for (const c of competencies) {
        if (!placed.has(c.key)) continue;
        const fitPieces = fitPiecesByKey.get(c.key) ?? [];
        // A competency asked nothing new keeps its row's not-elicited list.
        const notElicited =
          notElicitedByKey.get(c.key) ??
          state.rows.find((r) => r.competency === c.key && r.status !== "suggestion")?.notElicited ??
          [];
        const rubricHash = placementRubricHash(c, framework.standardsName);
        if (fitPieces.length < MIN_FIT_PIECES) {
          rows.push({
            competency: c.key,
            status: "no_data",
            noDataReason:
              fitPieces.length === 0 && notElicited.length > 0 ? "not_elicited" : "too_few_pieces",
            strengths: [],
            weaknesses: [],
            notElicited,
            pieces: fitPieces.map(pieceRef),
            rubricHash,
            model: COMPETENCY_FIT_MODEL,
          });
          continue;
        }
        const runs = runsByKey.get(c.key) ?? [];
        if (runs.length === 0) {
          // Every placement failed: write nothing, keep the previous pass.
          console.error(`[competencyScoring] every placement failed for ${c.key}; nothing written`);
          return { status: "failed", reason: `placement failed for ${c.key}`, calls: counter.calls };
        }
        const levels = runs.map((r) => r.level);
        const median = runs[medianRunIndex(levels)];
        rows.push({
          competency: c.key,
          status: "level",
          level: medianHalfGrade(levels) ?? median.level,
          low: Math.min(...runs.map((r) => r.low)),
          high: Math.max(...runs.map((r) => r.high)),
          runs: levels,
          strengths: median.strengths,
          weaknesses: median.weaknesses,
          rationale: median.rationale || undefined,
          notElicited,
          pieces: fitPieces.map(pieceRef),
          rubricHash,
          model: COMPETENCY_SCORER_MODEL,
        });
      }
    }

    // Step 3: a suggested rating for the parts a teacher rates from talks.
    // Fewer takes: no call and no row. A failed call leaves the parts
    // without a suggestion rather than holding the levels back.
    if (keepSuggestions) {
      for (const r of currentSuggestions) {
        keep.push({ scoreId: r._id, rubricHash: oralHash });
        if (r.suggestedRating) keptSuggestions[r.competency] = r.suggestedRating;
      }
    } else if (wantsSuggestion && anthropic !== null) {
      const reply = await callTool(ctx, anthropic, institutionId, counter, {
        model: COMPETENCY_ORAL_MODEL,
        effort: ORAL_EFFORT,
        system: buildOralSystemPrompt(),
        user: oralUser,
        tool: oralTool(suggestedParts),
        toolName: ORAL_TOOL_NAME,
      });
      const takeByRef = new Map(takes.map((t) => [t.refId, t]));
      for (const suggestion of parseOralReply(reply, suggestedParts, takes)) {
        rows.push({
          competency: suggestion.competency,
          status: "suggestion",
          suggestedRating: suggestion.rating,
          strengths: suggestion.points,
          weaknesses: [],
          notElicited: [],
          pieces: suggestion.takeRefIds.flatMap((refId) => {
            const take = takeByRef.get(refId);
            return take ? [{ kind: "decibel_take" as const, refId, title: take.title, date: take.date }] : [];
          }),
          rubricHash: oralHash,
          model: COMPETENCY_ORAL_MODEL,
        });
      }
    }

    const written = await ctx.runMutation(internal.competencyScores.recordPass, {
      scholarId: args.scholarId,
      ...(institutionId ? { institutionId } : {}),
      framework: framework.key,
      frameworkVersion: framework.version,
      // With questions still open, the pass must not look complete, so the
      // next one asks them again instead of skipping.
      evidenceHash: unanswered > 0 ? `${evidence.evidenceHash}~open` : evidence.evidenceHash,
      scoredAt: Date.now(),
      rows,
      keep,
      hold,
      snapshot: state.rows.map((row) => row._id),
    });
    if ("stale" in written) {
      return { status: "skipped", reason: "another pass wrote first; its scores stand" };
    }
    return {
      status: "scored",
      calls: counter.calls,
      fitQuestions,
      unanswered,
      held: hold.length,
      kept: keep.length,
      levels: {
        ...keptLevels,
        ...Object.fromEntries(
          rows.filter((r) => r.status !== "suggestion").map((r) => [r.competency, r.level ?? null]),
        ),
      },
      suggestions: {
        ...keptSuggestions,
        ...Object.fromEntries(
          rows.flatMap((r) => (r.suggestedRating ? [[r.competency, r.suggestedRating] as const] : [])),
        ),
      },
    };
  },
});
