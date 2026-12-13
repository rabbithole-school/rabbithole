/**
 * Prompts, tools and reply validation for competency scoring
 * (convex/competencyScoring.ts). Pure: no clock, no database, no school
 * identity — these prompts never name a school.
 *
 * Two steps per scholar:
 *   1. FIT CHECK (one call): which gathered pieces are fit evidence for each
 *      competency, and which skills the tasks never asked for.
 *   2. PLACEMENT (three independent calls per competency with >= 2 fit
 *      pieces): a holistic grade-scale level with a defensible range. The
 *      writing traits also see one example per grade (writingExemplars.ts).
 *
 * The method was settled by a spike: a holistic read of the whole body of
 * work, the way an experienced teacher reads it. A checklist with arithmetic
 * inflated every child to grades 6–9, so the scorer never counts features.
 *
 * Both tools are strict (the reply must match the schema). Strict mode refuses
 * array bounds other than minItems 0 or 1 and numeric bounds, so ranges and
 * known ids are checked in code (parseFitReply, parsePlacementReply).
 */

import type { Competency, CompetencyFramework, CompetencyRating } from "../../shared/competencyFrameworks";
import {
  COMPETENCY_LEVEL_MAX,
  isCompetencyRating,
  DESCRIPTOR_MAX_GRADE,
  DESCRIPTOR_MIN_GRADE,
  scoredCompetencies,
} from "../../shared/competencyFrameworks";
import { toHalfGrade } from "../../shared/competencyLevels";
import { mayEvidence, type EvidencePiece, type NotTypedByChild, type TakeEvidence } from "./competencyEvidence";
import { WRITING_EXEMPLARS } from "./writingExemplars";

// ── Shared rules (stated in both prompts) ───────────────────────────────────

/** The task-fit rule. Tests pin that both prompts carry it. */
export const TASK_FIT_RULE =
  'A skill the task never asked for and the child didn\'t show is "not elicited", never a weakness. A skill the child showed without being asked counts in their favor.';

/**
 * The child's-own-thinking rule. A tutor that asks leading questions can put
 * the whole conclusion in the question; the child's "yes" then shows nothing.
 * True for every competency read from answers, critical thinking above all.
 * Tests pin that both prompts carry it.
 */
export const OWN_THINKING_RULE =
  "Credit only thinking the child supplied. A conclusion the tutor's question already contained, or one the child merely agreed to, is not evidence of what the child understands or can reason out.";

const SOURCE_RULES = [
  OWN_THINKING_RULE,
  "Text copied from a book or another source is not the child's words; ignore it.",
  "A piece marked TUTOR-TRANSCRIBED contains words the tutor typed for the child, and a piece marked DICTATED was spoken by the child and spelled by speech-to-text. Neither is ever evidence about conventions (spelling, capitals, punctuation); both still count for everything else.",
  "A piece marked SCAN is a machine transcription of the child's handwriting. Its spelling and punctuation may have been read imperfectly, so treat it as weaker evidence about conventions than typed text.",
  "Answers that never had to point to a text (opinions, chat about the child's day, answers about something other than a text they read) are not evidence of reading comprehension.",
];

const KIND_LABEL: Record<EvidencePiece["kind"], string> = {
  writing: "WRITING BOX",
  scan: "SCAN",
  submitted: "SUBMITTED TEXT",
  answers: "ANSWERS TO THE TUTOR",
};

const NOT_TYPED_LABEL: Record<NotTypedByChild, string> = {
  tutor: "TUTOR-TRANSCRIBED",
  dictated: "DICTATED",
};

function pieceHeader(piece: EvidencePiece): string {
  const marks = [KIND_LABEL[piece.kind]];
  if (piece.notTypedByChild) marks.push(NOT_TYPED_LABEL[piece.notTypedByChild]);
  if (piece.truncated) marks.push("CUT FOR LENGTH");
  const date = new Date(piece.date).toISOString().slice(0, 10);
  return `## ${piece.id} — ${marks.join(", ")} — ${date} — "${piece.title}"`;
}

function renderPiece(piece: EvidencePiece): string {
  const parts = [pieceHeader(piece)];
  parts.push(`Task: ${piece.prompt?.trim() || "(not recorded)"}`);
  parts.push(
    piece.kind === "answers"
      ? `The tutor's questions and the child's answers:\n${piece.text}`
      : `The child's text:\n${piece.text}`,
  );
  return parts.join("\n");
}

// ── Step 1: fit check ───────────────────────────────────────────────────────

export const FIT_TOOL_NAME = "record_task_fit" as const;

export const FIT_TOOL = {
  name: FIT_TOOL_NAME,
  description:
    "Record, for each competency, which pieces are fit evidence and which skills the tasks never asked for.",
  strict: true,
  input_schema: {
    type: "object" as const,
    additionalProperties: false,
    required: ["competencies"],
    properties: {
      competencies: {
        type: "array" as const,
        description: "One entry per competency listed in the request.",
        items: {
          type: "object" as const,
          additionalProperties: false,
          required: ["key", "fitPieceIds", "notFitPieceIds", "notElicited"],
          properties: {
            key: { type: "string" as const, description: "The competency key, exactly as listed." },
            fitPieceIds: {
              type: "array" as const,
              items: { type: "string" as const },
              description: "Ids of the pieces still to sort (e.g. W1, A2) that are fit evidence for this competency.",
            },
            notFitPieceIds: {
              type: "array" as const,
              items: { type: "string" as const },
              description:
                "Ids of the pieces still to sort that are not fit evidence for this competency. Every piece still to sort goes in exactly one of the two lists.",
            },
            notElicited: {
              type: "array" as const,
              items: { type: "string" as const },
              description:
                "Short plain-language skills for this competency that none of the tasks asked for and the child didn't show (e.g. \"quoting the text\"). Empty when nothing is missing.",
            },
          },
        },
      },
    },
  },
};

export function buildFitSystemPrompt(): string {
  return [
    "You are an experienced elementary and middle-school teacher sorting a child's work before anyone grades it. You don't grade here. For each competency, you decide which pieces of work give fair evidence about it.",
    "",
    "A piece is fit evidence for a competency when the task gave the child a real chance to show that competency, or the child showed it anyway. Judge from the task and the child's text.",
    "",
    TASK_FIT_RULE,
    "",
    ...SOURCE_RULES,
    "",
    "For notElicited, list in a few plain words each skill in the competency's description that none of the tasks asked for and the child didn't show. These are gaps in what was asked, never weaknesses of the child.",
    "",
    "Each competency lists the pieces still to sort. Put every one of them in exactly one list: fitPieceIds when it is fit evidence, notFitPieceIds when it isn't. When a competency also lists pieces already sorted on an earlier day, those decisions stand; don't list them again, and read them only to judge notElicited.",
    "",
    `Report by calling ${FIT_TOOL_NAME}, with one entry for every competency listed.`,
  ].join("\n");
}

/** Where each evidence class usually comes from, as the fit check reads it. */
const DRAWS_ON: Partial<Record<Competency["evidence"], string>> = {
  writing: "Draws on the child's own extended writing (writing boxes, scans, submitted text).",
  answers: "Draws on the child's answers about texts they read.",
  reasoning:
    "Draws on the child's reasoning wherever it shows: answers to the tutor, writing boxes, submitted text and scans alike.",
};

export function competencySummary(competency: Competency): string {
  const descriptors = competency.descriptors ?? {};
  const range = [3, 4, 5, 6]
    .filter((g) => descriptors[g])
    .map((g) => `grade ${g}: ${descriptors[g]}`)
    .join(" | ");
  const lines = [
    `- ${competency.key} (${competency.label}${competency.standards ? `; ${competency.standards}` : ""}). For example, ${range}`,
  ];
  const drawsOn = DRAWS_ON[competency.evidence];
  if (drawsOn) lines.push(`  ${drawsOn}`);
  if (competency.fitGuidance) lines.push(`  ${competency.fitGuidance}`);
  return lines.join("\n");
}

/**
 * One competency's open fit questions: the pieces still to sort (`open`),
 * and the earlier verdicts that stand (`fit`, `notFit`), as piece ids.
 */
export interface FitQuestion {
  competency: Competency;
  open: readonly string[];
  fit: readonly string[];
  notFit: readonly string[];
}

/**
 * The fit check's request. With `questions`, only those competencies are
 * listed, each naming the pieces still to sort beside the verdicts that
 * stand, and only the pieces a listed competency still has to sort or
 * already rests on are shown. Without it, every competency and piece.
 */
export function buildFitUserMessage(
  framework: CompetencyFramework,
  pieces: readonly EvidencePiece[],
  questions?: readonly FitQuestion[],
): string {
  if (!questions) {
    return [
      `# Competencies\n${scoredCompetencies(framework).map(competencySummary).join("\n")}`,
      `# The child's work (${pieces.length} pieces)\n${pieces.map(renderPiece).join("\n\n")}`,
    ].join("\n\n");
  }
  const shownIds = new Set(questions.flatMap((q) => [...q.open, ...q.fit]));
  const shown = pieces.filter((p) => shownIds.has(p.id));
  const summaries = questions.map((q) => {
    const summary = competencySummary(q.competency);
    const notFit = q.notFit.filter((id) => shownIds.has(id));
    // Always name the pieces to sort: a competency with nothing sorted yet
    // once printed no list, and the prompt's "only pieces from Still to
    // sort" then read as "list none" (every verdict came back not fit).
    const toSort = `  Still to sort: ${q.open.join(", ")}.`;
    if (q.fit.length === 0 && notFit.length === 0) return `${summary}\n${toSort}`;
    const sorted = [
      ...(q.fit.length > 0 ? [`fit ${q.fit.join(", ")}`] : []),
      ...(notFit.length > 0 ? [`not fit ${notFit.join(", ")}`] : []),
    ].join("; ");
    return `${summary}\n${toSort} Already sorted (these stand): ${sorted}.`;
  });
  return [
    `# Competencies\n${summaries.join("\n")}`,
    `# The child's work (${shown.length} pieces)\n${shown.map(renderPiece).join("\n\n")}`,
  ].join("\n\n");
}

/**
 * The instructions one competency's fit verdicts depend on: the fit prompt,
 * that competency's summary (descriptors, evidence class, fit guidance) and
 * the code rule on whose spelling it takes. A change here re-judges that
 * competency's verdicts and no other's (competencyScoring.ts hashes it).
 */
export function fitRubricText(competency: Competency): string {
  return [
    buildFitSystemPrompt(),
    competencySummary(competency),
    competency.ownSpellingOnly ? "own spelling only" : "",
  ].join("\n");
}

/**
 * The instructions one competency's placement depends on: the placement
 * prompt (naming the framework's standards) and its descriptor ladder.
 */
export function placementRubricText(competency: Competency, standardsName?: string): string {
  return [buildPlacementSystemPrompt(standardsName), buildPlacementUserMessage(competency, [])].join("\n");
}

export interface FitResult {
  /** competency key → fit piece ids (known ids only, de-duplicated). */
  fit: Record<string, string[]>;
  /**
   * competency key → piece ids the reply actually answered, fit or not fit.
   * A piece in neither list was not answered: never read it as "not fit".
   * A competency the reply left out has no entry.
   */
  answered: Record<string, string[]>;
  notElicited: Record<string, string[]>;
}

/**
 * Validate the fit reply. Unknown competencies and piece ids are dropped; a
 * competency the reply left out gets no fit pieces. A piece the competency
 * may not rest on (`mayEvidence`: for an `ownSpellingOnly` competency, a piece
 * the child didn't type or an answers piece) is removed here as well as in
 * the prompt — the rule is too important to leave to the model alone. Null
 * when the reply isn't usable.
 */
export function parseFitReply(
  input: unknown,
  framework: CompetencyFramework,
  pieces: readonly EvidencePiece[],
): FitResult | null {
  const entries = (input as { competencies?: unknown } | null)?.competencies;
  if (!Array.isArray(entries)) return null;
  const byId = new Map(pieces.map((p) => [p.id, p]));
  const byKey = new Map(scoredCompetencies(framework).map((c) => [c.key, c]));
  const keys = new Set(byKey.keys());
  const fit: Record<string, string[]> = {};
  const answered: Record<string, string[]> = {};
  const notElicited: Record<string, string[]> = {};
  for (const key of keys) {
    fit[key] = [];
    notElicited[key] = [];
  }
  for (const entry of entries) {
    const e = entry as { key?: unknown; fitPieceIds?: unknown; notFitPieceIds?: unknown; notElicited?: unknown };
    const competency = typeof e.key === "string" ? byKey.get(e.key) : undefined;
    if (!competency) continue;
    const ids = Array.isArray(e.fitPieceIds) ? e.fitPieceIds : [];
    const notIds = Array.isArray(e.notFitPieceIds) ? e.notFitPieceIds : [];
    answered[competency.key] = [
      ...new Set(
        [...ids, ...notIds].filter((id): id is string => typeof id === "string" && byId.has(id)),
      ),
    ];
    fit[competency.key] = [
      ...new Set(
        ids.filter((id): id is string => {
          if (typeof id !== "string") return false;
          const piece = byId.get(id);
          if (!piece) return false;
          return mayEvidence(competency, piece);
        }),
      ),
    ];
    notElicited[competency.key] = (Array.isArray(e.notElicited) ? e.notElicited : [])
      .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      .map((s) => s.trim())
      .slice(0, 8);
  }
  return { fit, answered, notElicited };
}

// ── Step 2: holistic placement ──────────────────────────────────────────────

export const PLACEMENT_TOOL_NAME = "record_placement" as const;

const POINT = {
  type: "object" as const,
  additionalProperties: false,
  required: ["point", "quote"],
  properties: {
    point: { type: "string" as const, description: "One short sentence a teacher would write." },
    quote: { type: "string" as const, description: "A short verbatim quote from the child's own text." },
  },
};

export const PLACEMENT_TOOL = {
  name: PLACEMENT_TOOL_NAME,
  description: "Record this competency's grade-scale placement.",
  strict: true,
  input_schema: {
    type: "object" as const,
    additionalProperties: false,
    required: ["level", "low", "high", "strengths", "weaknesses", "rationale"],
    properties: {
      level: { type: "number" as const, description: "The level, in half grades (K = 0)." },
      low: { type: "number" as const, description: "The lowest level you would defend." },
      high: { type: "number" as const, description: "The highest level you would defend." },
      strengths: { type: "array" as const, items: POINT },
      weaknesses: { type: "array" as const, items: POINT },
      rationale: { type: "string" as const, description: "Two or three sentences." },
    },
  },
};

/**
 * `standardsName` names the scale (`CompetencyFramework.standardsName`):
 * "Common Core" when absent, so the reading and writing prompt, and every
 * rubric hash over it, is unchanged.
 */
export function buildPlacementSystemPrompt(standardsName = "Common Core"): string {
  return [
    `You are an experienced teacher placing one child's work on the ${standardsName} grade scale, one competency at a time.`,
    "",
    `Scale: kindergarten is 0, and finishing all of grade N's expectations reads N + 1.0, so typical work at the end of grade 4 reads 5.0. The scale runs from 0 to ${COMPETENCY_LEVEL_MAX}. Use a "meets standard" bar, not an exemplary one. Give the level in half grades, and the range (low to high) you would defend.`,
    "",
    "Read the pieces whole, the way an experienced teacher would, and judge the child's usual performance across them, not their best or worst moment. Don't count features against a checklist. One recurring habit (for example a lowercase \"i\") is one weakness and never a cap on the level.",
    "",
    TASK_FIT_RULE,
    "",
    ...SOURCE_RULES,
    "",
    "Strengths and weaknesses each carry a short verbatim quote from the child's own text, never from a question or a source. Give two or three of each when the work supports them. Keep the rationale to two or three sentences, in plain words a parent could follow.",
    "",
    `Report by calling ${PLACEMENT_TOOL_NAME}.`,
  ].join("\n");
}

/**
 * The descriptor ladder in scale terms: each line opens with the level that
 * meeting its grade earns (meeting grade N reads N + 1.0). The lines once
 * opened with the bare grade ("- 4: …") beside a scale on which meeting
 * grade 4 reads 5.0, so the model had to add the one itself.
 */
export function renderDescriptors(competency: Competency): string {
  const descriptors = competency.descriptors ?? {};
  const lines: string[] = [];
  for (let g = DESCRIPTOR_MIN_GRADE; g <= DESCRIPTOR_MAX_GRADE; g++) {
    const grade = g === 0 ? "kindergarten" : `grade ${g}`;
    if (descriptors[g]) lines.push(`- ${(g + 1).toFixed(1)} = meets ${grade}: ${descriptors[g]}`);
  }
  return lines.join("\n");
}

/**
 * One example per grade of writing that meets it (writingExemplars.ts), shown
 * to the writing traits only. A ladder alone let the scorer hold real grade
 * 6–8 work to a flawless bar; seeing typical work at each level fixes about
 * half of that.
 */
export function renderWritingExemplars(): string {
  const examples = WRITING_EXEMPLARS.map((e) => {
    const grade = e.grade === 0 ? "kindergarten" : `grade ${e.grade}`;
    return `## ${(e.grade + 1).toFixed(1)} = meets ${grade} — ${e.textType}\nTask: ${e.task}\nThe text:\n${e.text}`;
  });
  return [
    "# Examples: writing that meets each grade",
    "Each example below shows on-demand writing at the level that meets its grade's writing standards, mistakes included. Use them to calibrate the bar for each level. Judge only the competency named above, and judge the child's work, not these examples.",
    ...examples,
  ].join("\n\n");
}

export function buildPlacementUserMessage(
  competency: Competency,
  pieces: readonly EvidencePiece[],
): string {
  return [
    `Competency: ${competency.label}${competency.standards ? ` (${competency.standards})` : ""}`,
    `# Each level and what the work must show to earn it\nEach line gives the level for work that meets that grade's expectations. Work that meets one line and clearly shows some of the next line's reads half a grade higher (meets grade 4 and shows some of grade 5: 5.5). Work that doesn't yet meet kindergarten's reads 0 or 0.5.\n${renderDescriptors(competency)}`,
    ...(competency.parent === "writing" ? [renderWritingExemplars()] : []),
    `# The child's work (${pieces.length} pieces)\n${pieces.map(renderPiece).join("\n\n")}`,
  ].join("\n\n");
}

export interface PlacementPoint {
  point: string;
  quote: string;
}

export interface Placement {
  level: number;
  low: number;
  high: number;
  strengths: PlacementPoint[];
  weaknesses: PlacementPoint[];
  rationale: string;
}

function points(raw: unknown): PlacementPoint[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((p) => p as { point?: unknown; quote?: unknown })
    .filter(
      (p): p is PlacementPoint =>
        typeof p.point === "string" && p.point.trim().length > 0 && typeof p.quote === "string",
    )
    .map((p) => ({ point: p.point.trim(), quote: p.quote.trim() }))
    .slice(0, 5);
}

/**
 * Validate one placement reply: levels rounded to half grades and clamped to
 * the scale, with low <= level <= high. Null when the level is missing.
 */
export function parsePlacementReply(input: unknown): Placement | null {
  const r = input as Record<string, unknown> | null;
  if (!r || typeof r.level !== "number" || !Number.isFinite(r.level)) return null;
  const level = toHalfGrade(r.level);
  const low = typeof r.low === "number" && Number.isFinite(r.low) ? toHalfGrade(r.low) : level;
  const high = typeof r.high === "number" && Number.isFinite(r.high) ? toHalfGrade(r.high) : level;
  return {
    level,
    low: Math.min(low, level),
    high: Math.max(high, level),
    strengths: points(r.strengths),
    weaknesses: points(r.weaknesses),
    rationale: typeof r.rationale === "string" ? r.rationale.trim() : "",
  };
}

// ── Oral communication suggestion (Decibel meter takes) ─────────────────────
//
// One call per scholar with at least MIN_SUGGESTION_TAKES filed takes. It
// suggests a three-step rating for each part a teacher may be offered a
// suggestion on (`suggestedCompetencies`: Clarity and organization, Expression
// and delivery), with two or three points, each tied to a take. A teacher
// confirms or changes it; it is never the rating. Listening is never
// suggested: a talk alone shows nothing about listening.

export const ORAL_TOOL_NAME = "record_oral_suggestion" as const;

const ORAL_POINT = {
  type: "object" as const,
  additionalProperties: false,
  required: ["point", "takeId", "quote"],
  properties: {
    point: { type: "string" as const, description: "One short sentence a teacher would write." },
    takeId: { type: "string" as const, description: "The take this point rests on (e.g. T1)." },
    quote: {
      type: "string" as const,
      description: "A few of the child's words from that take's transcript, verbatim, or an empty string.",
    },
  },
};

const ORAL_PART = {
  type: "object" as const,
  additionalProperties: false,
  required: ["rating", "points"],
  properties: {
    rating: { type: "string" as const, enum: ["developing", "in_progress", "proficient"] },
    points: { type: "array" as const, items: ORAL_POINT, description: "Two or three points." },
  },
};

/** Strict, so arrays come back as arrays; the point count and take ids are checked in code (parseOralReply). */
export function oralTool(parts: readonly Competency[]) {
  return {
    name: ORAL_TOOL_NAME,
    description: "Record a suggested rating for each part, with the points it rests on.",
    strict: true,
    input_schema: {
      type: "object" as const,
      additionalProperties: false,
      required: parts.map((p) => p.key),
      properties: Object.fromEntries(parts.map((p) => [p.key, ORAL_PART])),
    },
  };
}

export function buildOralSystemPrompt(): string {
  return [
    "You are an experienced elementary and middle-school teacher listening back to a child's practice talks, filmed from the back of the classroom. You suggest a rating a teacher will confirm or change; you never decide it.",
    "",
    "Rate each part on three steps: developing (rarely shows it yet), in progress (shows it some of the time, or with support) and proficient (shows it reliably for a child of this age). Judge the child's usual performance across the takes, not their best or worst one, and judge it against what is typical for their grade.",
    "",
    "Read the takes whole, the way a teacher who heard them would. Don't count features against a checklist, and don't turn the numbers into a score: a fast pace suits an excited story, and a few ums are normal in any talk.",
    "",
    "What you have is a speech-to-text transcript and the meter's counts (length, words a minute, ums and uhs). You can't hear the voice, so for delivery judge pace, fillers, false starts and phrasing, and say nothing about tone or volume you can't know. Spelling and punctuation in a transcript are the machine's, never the child's.",
    "",
    "Give two or three points per part, each tied to one take by its id, in plain words a teacher could say to the child. Quote the child's own words when a short quote shows the point.",
    "",
    `Report by calling ${ORAL_TOOL_NAME}.`,
  ].join("\n");
}

function renderTake(take: TakeEvidence): string {
  const date = new Date(take.date).toISOString().slice(0, 10);
  const minutes = take.durationMs / 60_000;
  const seconds = Math.round(take.durationMs / 1000);
  const counts = [
    `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} long`,
    `${take.wordCount} words`,
    ...(minutes >= 0.25 && take.wordCount > 0 ? [`${Math.round(take.wordCount / minutes)} words a minute`] : []),
    `${take.fillerCount} ums and uhs`,
  ];
  return [
    `## ${take.id} — ${date} — "${take.title}"${take.truncated ? " — CUT FOR LENGTH" : ""}`,
    `Task: ${take.prompt?.trim() || "(not recorded)"}`,
    `Meter: ${counts.join(", ")}`,
    `Transcript:\n${take.transcript}`,
  ].join("\n");
}

export function buildOralUserMessage(
  parts: readonly Competency[],
  takes: readonly TakeEvidence[],
  gradeLevel: string | null,
): string {
  return [
    `The child's grade: ${gradeLevel?.trim() || "not recorded"}.`,
    `# The parts to rate\n${parts.map((p) => `- ${p.key} (${p.label}): ${p.description ?? ""}`).join("\n")}`,
    `# The child's takes (${takes.length})\n${takes.map(renderTake).join("\n\n")}`,
  ].join("\n\n");
}

export interface OralSuggestion {
  competency: string;
  rating: CompetencyRating;
  /** `refId`: the take's portfolio item. */
  points: { point: string; quote: string; refId: string }[];
  /** The takes the points rest on, in take order. */
  takeRefIds: string[];
}

/** Most points kept per part. */
const MAX_ORAL_POINTS = 3;

/**
 * Validate the reply: a part needs a known rating and at least one point tied
 * to a take that exists; points on unknown takes are dropped, at most three
 * kept. A part that fails is left out (no suggestion for it).
 */
export function parseOralReply(
  input: unknown,
  parts: readonly Competency[],
  takes: readonly TakeEvidence[],
): OralSuggestion[] {
  const r = input as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return [];
  const refById = new Map(takes.map((t) => [t.id, t.refId]));
  const order = new Map(takes.map((t, i) => [t.refId, i]));
  const out: OralSuggestion[] = [];
  for (const part of parts) {
    const raw = r[part.key] as { rating?: unknown; points?: unknown } | undefined;
    if (!raw || !isCompetencyRating(raw.rating) || !Array.isArray(raw.points)) continue;
    const points = raw.points
      .map((p) => p as { point?: unknown; takeId?: unknown; quote?: unknown })
      .filter((p) => typeof p.point === "string" && p.point.trim().length > 0 && typeof p.takeId === "string")
      .flatMap((p) => {
        const refId = refById.get((p.takeId as string).trim());
        return refId
          ? [{ point: (p.point as string).trim(), quote: typeof p.quote === "string" ? p.quote.trim() : "", refId }]
          : [];
      })
      .slice(0, MAX_ORAL_POINTS);
    if (points.length === 0) continue;
    const takeRefIds = [...new Set(points.map((p) => p.refId))].sort(
      (a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0),
    );
    out.push({ competency: part.key, rating: raw.rating, points, takeRefIds });
  }
  return out;
}
