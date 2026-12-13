/**
 * Gather one scholar's evidence for competency scoring
 * (convex/competencyScoring.ts): the child's own extended writing and their
 * answers to the tutor's questions, from the last EVIDENCE_WINDOW_DAYS.
 * Qualification, dedupe and caps are pure (lib/competencyEvidence.ts).
 *
 * Sources:
 *   - writing boxes: text artifacts the scholar last edited, in their own
 *     non-test-drive sessions;
 *   - scans: ready portfolio items attributed to the scholar alone;
 *   - Decibel meter takes (`takes`, never pieces): filed to the scholar alone,
 *     with a transcript, for the oral communication suggestion only;
 *   - submitted text: a deliverable's textContent when no artifact backs it;
 *   - answers: the scholar's turns of >= MIN_ANSWER_WORDS, each paired with
 *     the tutor turn before it, one piece per session.
 *
 * A scholar whose teacher-set write mode is "voice" dictates: their typed
 * pieces are marked so and never judged for conventions (scans stay
 * eligible, since those are their own handwriting).
 *
 * Scope "science" (the Science framework's `evidenceScope`) keeps only the
 * sessions and scans that carry a note tagged with an NGSS expectation, the
 * same tags the Science page counts (convex/scienceStandards.ts), and reads no
 * takes. Superseded notes count: the work they were written on is still
 * science.
 *
 * Internal only. The clock comes in as `nowMs` (queries never read it).
 */

import { sessionAppContextFor } from "../shared/appSurface";
import { v } from "convex/values";
import { internalQuery, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  EVIDENCE_WINDOW_MS,
  MAX_ANSWER_SESSIONS,
  MIN_ANSWERS_PER_SESSION,
  evidenceHash,
  looksLikeStructured,
  passHash,
  selectTakes,
  takeIsFiled,
  type TakeCandidate,
  type TakeEvidence,
  notTypedByChildFor,
  plainWritingText,
  qualifiesAsAnswer,
  scanPieceTitle,
  selectPieces,
  type AnswerSessionCandidate,
  type AnswerTurn,
  type EvidencePiece,
  type WritingCandidate,
} from "./lib/competencyEvidence";
import { attributedScholarIds } from "./lib/portfolioAttributions";
import { writeModeOf } from "./lib/readingLevels";
import { scholarInstitutionId } from "./lib/scholarEnrollment";
import { isTeacherArchived } from "../shared/teacherArchive";

/** Which work counts (`CompetencyFramework.evidenceScope`); absent means all of it. */
export type EvidenceScope = "science";

// NGSS_SUBJECT in convex/ngssData.ts, as convex/scienceStandards.ts keeps it
// (importing that module would bundle the whole NGSS dataset).
const NGSS_SUBJECT = "Science";

/** The sessions and portfolio items behind a scholar's NGSS-tagged notes. */
async function scienceWorkIds(
  ctx: Pick<QueryCtx, "db">,
  scholarId: Id<"users">,
): Promise<{ sessionIds: Set<string>; itemIds: Set<string> }> {
  const sessionIds = new Set<string>();
  const itemIds = new Set<string>();
  const isScience = new Map<string, boolean>();
  const notes = await ctx.db
    .query("masteryObservations")
    .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
    .collect();
  for (const note of notes) {
    if (!note.standardIds?.length || (!note.sessionId && !note.portfolioItemId)) continue;
    let science = false;
    for (const id of note.standardIds) {
      if (!isScience.has(id)) isScience.set(id, (await ctx.db.get(id))?.subject === NGSS_SUBJECT);
      if (isScience.get(id)) {
        science = true;
        break;
      }
    }
    if (!science) continue;
    if (note.sessionId) sessionIds.add(note.sessionId);
    if (note.portfolioItemId) itemIds.add(note.portfolioItemId);
  }
  return { sessionIds, itemIds };
}

export interface GatheredEvidence {
  scholarId: Id<"users">;
  institutionId: Id<"institutions"> | null;
  gradeLevel: string | null;
  pieces: EvidencePiece[];
  /** Filed Decibel meter takes, newest first (lib/competencyEvidence.ts → selectTakes). */
  takes: TakeEvidence[];
  /** Over the pieces, and the takes once there are enough for a suggestion (`passHash`). */
  evidenceHash: string;
}

/** Activity title plus the deliverable's prompt and criteria, when present. */
function taskPrompt(activity: Doc<"activities"> | null, fallbackTitle?: string): string | undefined {
  const parts: string[] = [];
  const title = activity?.title ?? fallbackTitle;
  if (title) parts.push(`Activity: ${title}`);
  const deliverable = activity?.deliverable;
  if (deliverable?.prompt?.trim()) parts.push(`Asked to: ${deliverable.prompt.trim()}`);
  const criteria = deliverable?.criteria?.map((c) => c.label.trim()).filter(Boolean) ?? [];
  if (criteria.length > 0) parts.push(`Looked for: ${criteria.join("; ")}`);
  return parts.length > 0 ? parts.join("\n") : undefined;
}

/** A user turn that is the scholar's own answer, not staff, an app or a tool. */
function isScholarAnswerTurn(m: Doc<"messages">, session: Doc<"sessions">): boolean {
  if (m.role !== "user") return false;
  if (m.byStaff || m.chatPractice || m.notebookEntry || m.instruction || m.toolAction) return false;
  if (m.readAloudOf) return false;
  if (m.inputModality === "app") return false;
  // App-designer turns are build requests, not answers. An absent thread in a
  // vibecode session reads as "designer" (schema: messages.thread).
  if (m.thread === "designer") return false;
  if (
    m.thread === undefined &&
    sessionAppContextFor({ sessionMode: session.sessionMode, role: "work", hasApp: false }).builderPrimary
  ) {
    return false;
  }
  return qualifiesAsAnswer(m.content);
}

async function answerTurnsFor(
  ctx: Pick<QueryCtx, "db">,
  session: Doc<"sessions">,
): Promise<AnswerTurn[]> {
  const userTurns = (
    await ctx.db
      .query("messages")
      .withIndex("by_session_role", (q) => q.eq("sessionId", session._id).eq("role", "user"))
      .collect()
  ).filter((m) => isScholarAnswerTurn(m, session));
  if (userTurns.length < MIN_ANSWERS_PER_SESSION) return [];
  const assistantTurns = await ctx.db
    .query("messages")
    .withIndex("by_session_role", (q) => q.eq("sessionId", session._id).eq("role", "assistant"))
    .collect();
  // Both lists come back in creation order; walk them together.
  const turns: AnswerTurn[] = [];
  let a = 0;
  let lastQuestion = "";
  for (const answer of userTurns) {
    while (a < assistantTurns.length && assistantTurns[a]._creationTime < answer._creationTime) {
      if (assistantTurns[a].content.trim()) lastQuestion = assistantTurns[a].content;
      a++;
    }
    turns.push({ question: lastQuestion, answer: answer.content, at: answer._creationTime });
  }
  return turns;
}

export async function gatherCompetencyEvidence(
  ctx: Pick<QueryCtx, "db">,
  scholarId: Id<"users">,
  nowMs: number,
  scope?: EvidenceScope,
): Promise<GatheredEvidence | null> {
  const scholar = await ctx.db.get(scholarId);
  if (!scholar) return null;
  const cutoff = nowMs - EVIDENCE_WINDOW_MS;
  const science = scope === "science" ? await scienceWorkIds(ctx, scholarId) : null;
  const institutionId = (await scholarInstitutionId(ctx, scholarId)) ?? null;
  // Typed pieces carry no per-piece typed-vs-dictated record, so the write
  // mode stands for all of them.
  const dictates = writeModeOf(scholar) === "voice";
  const typist = (tutorTranscribed: boolean | undefined) => {
    const notTypedByChild = notTypedByChildFor({ tutorTranscribed: !!tutorTranscribed, dictates });
    return notTypedByChild ? { notTypedByChild } : {};
  };

  const activityCache = new Map<string, Doc<"activities"> | null>();
  const activityFor = async (id: Id<"activities"> | undefined) => {
    if (!id) return null;
    if (!activityCache.has(id)) activityCache.set(id, await ctx.db.get(id));
    return activityCache.get(id) ?? null;
  };

  // ── Sessions in the window (never test drives or teacher-archived apps) ──
  const sessions = (
    await ctx.db
      .query("sessions")
      .withIndex("by_user", (q) => q.eq("userId", scholarId))
      .collect()
  )
    .filter((s) => !s.isTestDrive && !isTeacherArchived(s))
    .filter((s) => !science || science.sessionIds.has(s._id))
    .filter((s) => Math.max(s.lastMessageAt ?? 0, s._creationTime) >= cutoff)
    .sort(
      (a, b) =>
        Math.max(b.lastMessageAt ?? 0, b._creationTime) -
        Math.max(a.lastMessageAt ?? 0, a._creationTime),
    );
  const sessionById = new Map(sessions.map((s) => [s._id as string, s]));

  const writing: WritingCandidate[] = [];

  // ── Writing boxes ──
  for (const session of sessions) {
    const artifacts = await ctx.db
      .query("artifacts")
      .withIndex("by_session", (q) => q.eq("sessionId", session._id))
      .collect();
    for (const artifact of artifacts) {
      if (artifact.type !== undefined && artifact.type !== "text") continue;
      if (artifact.lastEditedBy !== "scholar") continue;
      const text = plainWritingText(artifact.content);
      if (!text) continue;
      writing.push({
        kind: "writing",
        refId: artifact._id,
        sessionId: session._id,
        title: artifact.title,
        date: Math.max(artifact._creationTime, session.lastMessageAt ?? 0),
        prompt: taskPrompt(await activityFor(session.activityId), session.title),
        text,
        ...typist(artifact.hasTutorTranscription),
        ...(artifact.revision !== undefined ? { revision: artifact.revision } : {}),
      });
    }
  }

  // ── Submitted text and scan-backed deliverables ──
  const deliverables = await ctx.db
    .query("deliverables")
    .withIndex("by_scholar_submittedAt", (q) => q.eq("scholarId", scholarId).gte("submittedAt", cutoff))
    .collect();
  const scanItemIds = new Set<Id<"portfolioItems">>();
  for (const d of deliverables) {
    if (science && !science.sessionIds.has(d.sessionId) && !(d.portfolioItemId && science.itemIds.has(d.portfolioItemId))) {
      continue;
    }
    if (d.portfolioItemId) {
      scanItemIds.add(d.portfolioItemId);
      // Handed in on a science session: the scan is science work too.
      science?.itemIds.add(d.portfolioItemId);
      continue;
    }
    const session = sessionById.get(d.sessionId) ?? (await ctx.db.get(d.sessionId));
    if (!session || session.isTestDrive || isTeacherArchived(session)) continue;
    // A deliverable backed by a live artifact is covered by that artifact:
    // the writing box when the scholar wrote it, nothing when the tutor did.
    if (d.artifactId && (await ctx.db.get(d.artifactId))) continue;
    const text = d.textContent ? plainWritingText(d.textContent) : "";
    if (!text || looksLikeStructured(text)) continue;
    const activity = await activityFor(d.activityId);
    writing.push({
      kind: "submitted",
      refId: d._id,
      sessionId: d.sessionId,
      title: activity?.title ?? session.title ?? "Submitted work",
      date: d.submittedAt,
      prompt: taskPrompt(activity, session.title),
      text,
      ...typist(d.hasTutorTranscription),
    });
  }

  // ── Scans attributed to the scholar ──
  for (const item of await ctx.db
    .query("portfolioItems")
    .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
    .collect()) {
    scanItemIds.add(item._id);
  }
  for (const row of await ctx.db
    .query("portfolioAttributions")
    .withIndex("by_scholar", (q) => q.eq("scholarId", scholarId))
    .collect()) {
    scanItemIds.add(row.portfolioItemId);
  }
  const takeCandidates: TakeCandidate[] = [];
  for (const itemId of scanItemIds) {
    const item = await ctx.db.get(itemId);
    if (!item || item.processingStatus !== "ready" || !item.extractedText?.trim()) continue;
    if (science && (item.source === "decibel_meter" || !science.itemIds.has(item._id))) continue;
    if (item.source === "decibel_meter") {
      // A talk's transcript is speech, spelled by speech-to-text: never a
      // writing piece. Filed to this scholar alone, it is a take.
      if (item._creationTime < cutoff) continue;
      const attributedTo = await attributedScholarIds(ctx, item);
      if (attributedTo.length !== 1 || attributedTo[0] !== scholarId) continue;
      const take = await ctx.db
        .query("decibelMeterTakes")
        .withIndex("by_portfolio_item", (q) => q.eq("portfolioItemId", item._id))
        .first();
      if (!take || take.transcriptStatus !== "ready" || !takeIsFiled(item, take)) continue;
      const activity = await activityFor(item.activityId);
      const prompt = taskPrompt(activity);
      takeCandidates.push({
        refId: item._id,
        title: item.label ?? item.title,
        date: item._creationTime,
        ...(prompt ? { prompt } : {}),
        durationMs: take.durationMs,
        wordCount: take.wordCount ?? 0,
        fillerCount: take.fillerCount ?? 0,
        transcript: item.extractedText,
      });
      continue;
    }
    const filedAt = item.firstFiledAt ?? item._creationTime;
    if (filedAt < cutoff) continue;
    const attributed = await attributedScholarIds(ctx, item);
    if (!attributed.includes(scholarId)) continue;
    // A page filed to several scholars (a shared worksheet) can't say which
    // child wrote which words, and in practice one child wrote it: counting it
    // as each one's writing gave every attributed scholar that child's level.
    if (attributed.length > 1) continue;
    const activity = await activityFor(item.activityId);
    writing.push({
      kind: "scan",
      refId: item._id,
      title: scanPieceTitle(item),
      date: filedAt,
      prompt: taskPrompt(activity),
      text: item.extractedText.trim(),
    });
  }

  // ── Answers to the tutor, newest sessions first ──
  const answerSessions: AnswerSessionCandidate[] = [];
  for (const session of sessions) {
    if (answerSessions.length >= MAX_ANSWER_SESSIONS) break;
    const turns = await answerTurnsFor(ctx, session);
    if (turns.length < MIN_ANSWERS_PER_SESSION) continue;
    answerSessions.push({
      refId: session._id,
      title: session.title ?? "Tutor session",
      prompt: taskPrompt(await activityFor(session.activityId), session.title),
      turns,
    });
  }

  const pieces = selectPieces({ writing, answerSessions });
  const takes = selectTakes(takeCandidates);
  return {
    scholarId,
    institutionId,
    gradeLevel: scholar.gradeLevel ?? null,
    pieces,
    takes,
    evidenceHash: passHash(evidenceHash(pieces), takes),
  };
}

export const gather = internalQuery({
  args: { scholarId: v.id("users"), nowMs: v.number(), scope: v.optional(v.literal("science")) },
  handler: async (ctx, args): Promise<GatheredEvidence | null> =>
    await gatherCompetencyEvidence(ctx, args.scholarId, args.nowMs, args.scope),
});
