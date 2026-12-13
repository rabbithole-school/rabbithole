/**
 * Pure qualification rules for competency evidence (the gatherer is
 * convex/competencyEvidence.ts; the scorer is convex/competencyScoring.ts).
 *
 * A "piece" is one thing the scorer reads whole: a writing box, a scanned
 * page, a submitted text, or one session's answers to the tutor's questions.
 * The floors below keep out pieces too short to say anything about a grade
 * level; a short piece would only add noise to a holistic read.
 */

import { MIN_SUGGESTION_TAKES } from "../../shared/competencyFrameworks";

/** How far back the gatherer looks. */
export const EVIDENCE_WINDOW_DAYS = 120;
export const EVIDENCE_WINDOW_MS = EVIDENCE_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** A writing box or submitted text qualifies at both floors. */
export const MIN_WRITING_WORDS = 60;
export const MIN_WRITING_SENTENCES = 5;
/** A scan is a transcription of handwriting, so only a word floor applies. */
export const MIN_SCAN_WORDS = 60;
/** One answer to a tutor question counts at this many words. */
export const MIN_ANSWER_WORDS = 15;
/** A session becomes an "answers" piece with at least this many answers. */
export const MIN_ANSWERS_PER_SESSION = 3;

/** Newest writing pieces (boxes, scans, submitted text) kept. */
export const MAX_WRITING_PIECES = 12;
/** Newest answer sessions kept. */
export const MAX_ANSWER_SESSIONS = 12;
/** Per-piece text cap, so one long piece can't crowd out the rest. */
export const MAX_PIECE_CHARS = 6000;
/** A tutor question is context, not evidence: keep it short. */
export const MAX_QUESTION_CHARS = 600;

export const TRUNCATION_MARKER = "\n[…the rest of this piece was cut for length]";

export type PieceKind = "writing" | "scan" | "submitted" | "answers";

export interface EvidencePiece {
  /** Short id the model cites ("W1", "A2"); unique within one gather. */
  id: string;
  kind: PieceKind;
  /** The source row's id (artifact, portfolio item, deliverable, session). */
  refId: string;
  /**
   * The session the piece came from, when it came from one (writing boxes,
   * submitted text, answers): where a teacher reads it. Absent for a scan.
   */
  sessionId?: string;
  title: string;
  /** Newest edit or submission time, ms. */
  date: number;
  /** What the child was asked to do, when known. */
  prompt?: string;
  /** The child's text (answers: rendered Q/A pairs). */
  text: string;
  /**
   * Set when the child did not type these characters, so the piece is never
   * evidence about conventions (spelling, capitals, punctuation): "tutor" when
   * the tutor typed words for the child, "dictated" when the child writes by
   * voice (the teacher-set write mode) and speech-to-text did the spelling.
   * Absent: the child typed it, or it is a scan of their handwriting.
   */
  notTypedByChild?: NotTypedByChild;
  /** Text was cut at MAX_PIECE_CHARS. */
  truncated?: boolean;
  /** Length of the untruncated text, for the evidence hash. */
  contentLength: number;
  /** Artifact revision, when the source has one. */
  revision?: number;
}

export type NotTypedByChild = "tutor" | "dictated";

/**
 * Who put a typed piece's characters down when the child didn't. Tutor
 * transcription wins (it names the piece itself); otherwise a scholar whose
 * write mode is "voice" dictates everything they type. Only for typed pieces
 * (writing boxes, submitted text): a scan is the child's own handwriting.
 */
export function notTypedByChildFor(args: {
  tutorTranscribed: boolean;
  dictates: boolean;
}): NotTypedByChild | undefined {
  if (args.tutorTranscribed) return "tutor";
  if (args.dictates) return "dictated";
  return undefined;
}

/**
 * Whether a piece may be evidence about conventions. Never a piece the child
 * didn't type, and never answers to the tutor (chat turns, often dictated,
 * and not extended writing; the framework draws conventions from writing).
 */
export function fitForConventions(piece: Pick<EvidencePiece, "kind" | "notTypedByChild">): boolean {
  return piece.kind !== "answers" && piece.notTypedByChild === undefined;
}

/**
 * Whether `piece` may be evidence for `competency` at all. The fit check
 * offers every piece to every competency and judges fit itself; the one rule
 * enforced in code is a spelling-bound competency (`ownSpellingOnly`:
 * conventions), which takes only pieces that pass `fitForConventions`.
 * Every other evidence class — "reasoning" included — takes any kind,
 * dictated and tutor-transcribed pieces too.
 */
export function mayEvidence(
  competency: { ownSpellingOnly?: boolean },
  piece: Pick<EvidencePiece, "kind" | "notTypedByChild">,
): boolean {
  return !competency.ownSpellingOnly || fitForConventions(piece);
}

export interface AnswerTurn {
  question: string;
  answer: string;
  at: number;
}

/** Plain text from a writing box: strips HTML, keeping block breaks. */
export function plainWritingText(content: string): string {
  const trimmed = content.trim();
  if (!/<[a-z][\s\S]*>/i.test(trimmed)) return trimmed;
  return trimmed
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

/** Serialized structured content (JSON) is never writing. */
export function looksLikeStructured(text: string): boolean {
  const t = text.trim();
  return t.startsWith("{") || t.startsWith("[");
}

export function countWords(text: string): number {
  return text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}

/**
 * Sentences: runs ending at . ! ? or a line break, with at least two words.
 * A line break counts as a boundary because young writers often skip end
 * punctuation; a piece of five unpunctuated lines is still five sentences.
 */
export function countSentences(text: string): number {
  return text
    .split(/[.!?]+(?=[\s"'”’)]|$)|\n+/)
    .filter((segment) => countWords(segment) >= 2).length;
}

export function qualifiesAsWriting(text: string): boolean {
  return (
    !looksLikeStructured(text) &&
    countWords(text) >= MIN_WRITING_WORDS &&
    countSentences(text) >= MIN_WRITING_SENTENCES
  );
}

export function qualifiesAsScan(text: string): boolean {
  return countWords(text) >= MIN_SCAN_WORDS;
}

/**
 * A scan's title: the teacher's label, else the page's printed heading, else
 * the item title. `documentHeading` is "" on a page that prints no heading
 * (the reader looked and found none), so empty values must fall through:
 * `??` stopped at that "" and the piece showed with no title at all.
 */
export function scanPieceTitle(item: {
  label?: string;
  documentHeading?: string;
  title: string;
}): string {
  return item.label?.trim() || item.documentHeading?.trim() || item.title;
}

export function qualifiesAsAnswer(text: string): boolean {
  return countWords(text) >= MIN_ANSWER_WORDS;
}

/** Cut to `max` characters at a word boundary, with a marker. */
export function truncateText(
  text: string,
  max = MAX_PIECE_CHARS,
): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  const body = lastSpace > max * 0.8 ? cut.slice(0, lastSpace) : cut;
  return { text: body.trimEnd() + TRUNCATION_MARKER, truncated: true };
}

function clip(text: string, max: number): string {
  const flat = text.trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** One session's answers rendered as Q/A pairs, oldest first. */
export function renderAnswers(turns: readonly AnswerTurn[]): string {
  return [...turns]
    .sort((a, b) => a.at - b.at)
    .map(
      (turn, i) =>
        `Q${i + 1} (tutor): ${clip(turn.question, MAX_QUESTION_CHARS) || "(no question before this)"}\nA${i + 1} (child): ${turn.answer.trim()}`,
    )
    .join("\n\n");
}

export type WritingCandidate = Omit<EvidencePiece, "id" | "truncated" | "contentLength" | "text"> & {
  text: string;
  /** Rows this piece also stands for (a deliverable submitted from the artifact). */
  coversRefIds?: string[];
};

export type AnswerSessionCandidate = {
  refId: string;
  title: string;
  prompt?: string;
  turns: AnswerTurn[];
};

/**
 * Pick, dedupe, cap and id the pieces.
 *
 * Writing: a candidate whose refId another candidate already covers (a
 * deliverable submitted from a writing box that is itself a candidate) is
 * dropped; only qualifying text survives; newest first, at most
 * MAX_WRITING_PIECES. Answers: sessions with at least MIN_ANSWERS_PER_SESSION
 * qualifying answers, newest first, at most MAX_ANSWER_SESSIONS.
 */
export function selectPieces(input: {
  writing: readonly WritingCandidate[];
  answerSessions: readonly AnswerSessionCandidate[];
}): EvidencePiece[] {
  const covered = new Set<string>();
  for (const candidate of input.writing) {
    for (const ref of candidate.coversRefIds ?? []) covered.add(ref);
  }
  const seen = new Set<string>();
  const writing = input.writing
    .filter((candidate) => {
      if (covered.has(candidate.refId) || seen.has(candidate.refId)) return false;
      seen.add(candidate.refId);
      return candidate.kind === "scan"
        ? qualifiesAsScan(candidate.text)
        : qualifiesAsWriting(candidate.text);
    })
    .sort((a, b) => b.date - a.date)
    .slice(0, MAX_WRITING_PIECES);

  const answers = input.answerSessions
    .map((session) => ({
      ...session,
      turns: session.turns.filter((turn) => qualifiesAsAnswer(turn.answer)),
    }))
    .filter((session) => session.turns.length >= MIN_ANSWERS_PER_SESSION)
    .map((session) => ({
      session,
      date: Math.max(...session.turns.map((turn) => turn.at)),
    }))
    .sort((a, b) => b.date - a.date)
    .slice(0, MAX_ANSWER_SESSIONS);

  const pieces: EvidencePiece[] = [];
  writing.forEach((candidate, i) => {
    const { coversRefIds: _covers, text, ...rest } = candidate;
    const cut = truncateText(text);
    pieces.push({
      ...rest,
      id: `W${i + 1}`,
      text: cut.text,
      contentLength: text.length,
      ...(cut.truncated ? { truncated: true } : {}),
    });
  });
  answers.forEach(({ session, date }, i) => {
    const full = renderAnswers(session.turns);
    const cut = truncateText(full);
    pieces.push({
      id: `A${i + 1}`,
      kind: "answers",
      refId: session.refId,
      sessionId: session.refId,
      title: session.title,
      date,
      ...(session.prompt ? { prompt: session.prompt } : {}),
      text: cut.text,
      contentLength: full.length,
      ...(cut.truncated ? { truncated: true } : {}),
    });
  });
  return pieces;
}

/**
 * A stable fingerprint of what the scorer would read: each piece's source id,
 * content length, revision and who typed it, order-independent. The typist
 * is in it because a dictated piece reads differently for conventions, so a
 * write-mode change must re-score. Equal hashes mean nothing
 * the scorer sees has changed, so a pass can be skipped. FNV-1a over 32 bits
 * twice (two seeds) — collision-safe enough for a skip check, and runs in the
 * default Convex runtime without node:crypto.
 */
export function evidenceHash(
  pieces: ReadonlyArray<
    Pick<EvidencePiece, "kind" | "refId" | "contentLength" | "revision" | "notTypedByChild">
  >,
): string {
  const key = pieces
    .map((p) => `${p.kind}:${p.refId}:${p.contentLength}:${p.revision ?? ""}:${p.notTypedByChild ?? ""}`)
    .sort()
    .join("|");
  return `${fnvHash(key)}-${pieces.length}`;
}

/**
 * The pass's fingerprint with the Decibel meter takes in it. Below
 * MIN_SUGGESTION_TAKES the takes say nothing (no suggestion is made), so the
 * hash is the pieces' alone and a scholar without takes never re-scores.
 */
export function passHash(
  piecesHash: string,
  takes: ReadonlyArray<Pick<TakeEvidence, "refId" | "contentLength">>,
): string {
  if (takes.length < MIN_SUGGESTION_TAKES) return piecesHash;
  const key = takes
    .map((t) => `${t.refId}:${t.contentLength}`)
    .sort()
    .join("|");
  return `${piecesHash}+${fnvHash(key)}-${takes.length}`;
}

/** The takes' part of a pass hash (`passHash`), or null when the pass read no takes. */
export function takesPartOf(passHashValue: string): string | null {
  const at = passHashValue.indexOf("+");
  return at < 0 ? null : passHashValue.slice(at + 1);
}

/**
 * A fingerprint of one piece exactly as the fit check and the placement read
 * it, without its per-gather id (W1, A2) or date: kind, who typed it, whether
 * it was cut, title, task and text. Equal means the scorer would see the same
 * piece, so a fit verdict on it still stands.
 */
export function pieceContentHash(
  piece: Pick<EvidencePiece, "kind" | "notTypedByChild" | "truncated" | "title" | "prompt" | "text">,
): string {
  return fingerprint(
    JSON.stringify([
      piece.kind,
      piece.notTypedByChild ?? "",
      piece.truncated ? 1 : 0,
      piece.title,
      piece.prompt ?? "",
      piece.text,
    ]),
  );
}

/** The key a piece is remembered under across passes. */
export function pieceKeyOf(piece: { kind: string; refId: string }): string {
  return `${piece.kind}:${piece.refId}`;
}

/** FNV-1a fingerprint of any text (two 32-bit seeds), for skip checks. */
export function fingerprint(text: string): string {
  return fnvHash(text);
}

function fnvHash(key: string): string {
  const fnv = (seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  };
  return `${fnv(0x811c9dc5)}${fnv(0x2545f491)}`;
}

// ── Decibel meter takes (suggestions for oral communication) ────────────────

/** Newest filed takes a suggestion reads. */
export const MAX_SUGGESTION_TAKES = 8;
/** Per-take transcript cap. */
export const MAX_TAKE_CHARS = 4000;

/**
 * One filed Decibel meter take, as the oral suggestion reads it: what the
 * child said (Whisper's transcript) and the meter's counts. Never a writing
 * piece: speech-to-text spelled it, and a talk is not writing.
 */
export interface TakeEvidence {
  /** Short id the model cites ("T1"); unique within one gather. */
  id: string;
  /** The take's portfolio item. */
  refId: string;
  title: string;
  /** When it was recorded, ms. */
  date: number;
  prompt?: string;
  durationMs: number;
  wordCount: number;
  fillerCount: number;
  transcript: string;
  truncated?: boolean;
  /** Length of the untruncated transcript, for the hash. */
  contentLength: number;
}

export type TakeCandidate = Omit<TakeEvidence, "id" | "transcript" | "truncated" | "contentLength"> & {
  transcript: string;
};

/** Newest first, capped, ids T1… in that order, transcripts cut at MAX_TAKE_CHARS. */
export function selectTakes(candidates: readonly TakeCandidate[]): TakeEvidence[] {
  return [...candidates]
    .filter((c) => c.transcript.trim().length > 0)
    .sort((a, b) => b.date - a.date)
    .slice(0, MAX_SUGGESTION_TAKES)
    .map((c, i) => {
      const full = c.transcript.trim();
      const truncated = full.length > MAX_TAKE_CHARS;
      return {
        ...c,
        id: `T${i + 1}`,
        transcript: truncated ? `${full.slice(0, MAX_TAKE_CHARS)}${TRUNCATION_MARKER}` : full,
        contentLength: full.length,
        ...(truncated ? { truncated: true } : {}),
      };
    });
}

/**
 * Whether a take counts as filed to its speaker: staff filed or confirmed it,
 * or the meter's user named the speaker. A speaker matched only from the
 * transcript's own "I'm …" is a guess, and doesn't count until staff file it.
 */
export function takeIsFiled(
  item: { firstFiledAt?: number; matchStatus: string },
  take: { speakerChosenAt?: number },
): boolean {
  return item.firstFiledAt !== undefined || item.matchStatus === "confirmed" || take.speakerChosenAt !== undefined;
}
