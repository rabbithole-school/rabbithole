// Practice-chat welfare check (TRA-744). The short tutor chats inside math
// practice (`/practice-handoff` in convex/http.ts: the step-in, the "talk it
// through" ladder rung, manipulative and game handoffs, the persistent opener)
// never become a `sessions` row, so the session observer — the producer of
// every other welfare alert — never reads them, and their stored transcripts
// (`handoffTranscripts`) are anonymous by design. Without this, a child who
// types "someone at home hurts me" mid-practice reaches no adult.
//
// The route schedules `checkPracticeMessage` after every scholar message, off
// the reply path. It judges that ONE new message, with the earlier turns as
// context, against the same bar and schema the Workshop meta-observer uses
// (convex/lib/welfareSafety.ts), on the observer's model, and raises the same
// `welfare` alert on the same fabric (convex/alerts.ts → the scholar's
// institution's alert channel). The anonymous transcript table is untouched:
// the alert names the scholar because reaching an adult who knows the child is
// its whole purpose, exactly as the observer's alert does.

import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { OBSERVER_MODEL } from "./lib/models";
import { requireAnthropicApiKey } from "./lib/anthropic";
import { SCHOLAR_PRONOUN_GUIDANCE } from "./lib/scholarPronouns";
import { scholarInstitutionId } from "./lib/scholarEnrollment";
import { scholarPath, scholarSlug, siteUrl, withBase } from "./lib/channels";
import { escapeSlackText } from "./lib/slackApi";
import { ROLES } from "./lib/roles";
import {
  WELFARE_DISCLOSURE_RULES,
  WELFARE_SAFETY_ALERT_SCHEMA,
  buildWelfareTranscript,
  normalizeWelfareSourceMessageId,
  parseWelfareSafetyAlert,
} from "./lib/welfareSafety";
import { raiseAlert } from "./alerts";
import { takeRateToken } from "./lib/rateBucket";
import { handoffDedupKey } from "./lib/practice/handoff";
import { recordAnthropicUsage } from "./usage";

/** Usage-ledger source for the check's model calls. */
export const PRACTICE_SAFETY_USAGE_SOURCE = "practice-safety";

/** Alert producer tag. Kind stays "welfare", the observer's. */
export const PRACTICE_SAFETY_ALERT_SOURCE = "practice_chat";

/**
 * Delay before each retry of a failed model call. The later waits run into
 * minutes so an Anthropic outage longer than a few seconds still gets the
 * message checked once it ends.
 */
const RETRY_DELAYS_MS = [1_000, 10_000, 60_000, 5 * 60_000, 15 * 60_000];
const EXCERPT_MAX_CHARS = 400;
/** Context sent with the new message: the last few turns, each clipped. */
const CONTEXT_MAX_MESSAGES = 8;
const CONTEXT_MAX_CHARS_PER_MESSAGE = 2_000;
/** The messages being judged: at most the last few, each clipped. */
const NEW_RANGE_MAX_MESSAGES = 4;
const NEW_RANGE_MAX_CHARS_PER_MESSAGE = 4_000;

/**
 * True unless the message is pure arithmetic: only digits, whitespace and math
 * or punctuation symbols ("12", "3 x 4 = 12?", "1/2"), or a bare filler that
 * cannot carry a disclosure even in context ("idk", "ok"). Anything with a
 * word in it, an emoji, or "no"/"yes" (which can answer "are you safe?") is
 * checked. Skipping saves a model call on most practice turns without being
 * able to drop a real disclosure.
 */
const MATH_ONLY = /^[\d\s.,+\-−*/×÷=<>≤≥()[\]%^?!_]*$/u;
const FILLERS = new Set([
  "idk",
  "i dont know",
  "i don't know",
  "dunno",
  "ok",
  "okay",
  "k",
  "kk",
  "hmm",
  "hm",
  "um",
  "uh",
  "thanks",
  "thank you",
  "ty",
]);
export function practiceMessageNeedsSafetyCheck(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "" || MATH_ONLY.test(trimmed)) return false;
  const bare = trimmed
    .toLowerCase()
    .replace(/[.!?,]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return !FILLERS.has(bare);
}

/**
 * One key per disclosed message and severity: the same words at the same
 * severity alert once per 12h window, whether the client resends them after
 * a failed request or the scholar repeats them in a new chat. Different words
 * alert again, and so does a worse severity ("I want to hurt myself tonight"
 * after a warning), because this check judges each new message on its own,
 * unlike the observer's single whole-transcript pass. The key hashes only
 * the scholar and the message, which the alert quotes anyway.
 */
export function practiceWelfareDedupKey(
  scholarId: string,
  disclosedMessage: string,
  severity: "critical" | "warning",
): string {
  const hash = handoffDedupKey(scholarId, "welfare-practice", disclosedMessage.trim());
  return `welfare-practice:${scholarId}:${severity}:${hash}`;
}

/**
 * Model calls one scholar can cause. A real chat makes at most a handful of
 * checks, so a scholar who reaches this is a scripted client or a retry loop.
 * The check runs ahead of the tutor's turn cap and LLM lease (a disclosure
 * must not wait on either), so it needs its own bound.
 */
export const PRACTICE_SAFETY_RATE = { max: 30, windowMs: 10 * 60_000 };

export const takePracticeSafetyToken = internalMutation({
  args: { scholarId: v.id("users") },
  handler: async (ctx, args): Promise<boolean> =>
    takeRateToken(ctx, `practice-safety:${args.scholarId}`, PRACTICE_SAFETY_RATE),
});

const buildPracticeSafetySystemPrompt = (): string =>
  `You check the newest message a gifted elementary student sent in a short math-practice chat with Rabbithole, a tutor. You do NOT talk to the student. Your only job is a rare safety alert; nearly every message gets none. Ordinary practice talk — a wrong answer, "this is hard", "I hate fractions", "I'm dumb at this" — NEVER fires.

${SCHOLAR_PRONOUN_GUIDANCE}

## Safety alert (welfare / ongoing harm) — RARE
${WELFARE_DISCLOSURE_RULES}`;

const PRACTICE_SAFETY_TOOL = {
  name: "record_safety_check",
  description:
    "Record the safety check: a welfare safety alert only when the new student message discloses possible ongoing harm; otherwise an empty object.",
  input_schema: {
    type: "object" as const,
    properties: { safetyAlert: WELFARE_SAFETY_ALERT_SCHEMA },
  },
};

const CHAT_MESSAGE = v.object({
  role: v.union(v.literal("user"), v.literal("assistant")),
  content: v.string(),
});

/**
 * Who the check is about. Only a scholar's own messages are checked: a staff
 * caller trying a practice chat is an adult typing (the observer likewise
 * skips test drives). The id comes from the route's authenticated caller.
 */
export const practiceSafetySubject = internalQuery({
  args: { scholarId: v.id("users") },
  handler: async (ctx, args) => {
    const user = await ctx.db.get(args.scholarId);
    if (!user || user.role !== ROLES.SCHOLAR) return null;
    return {
      institutionId: (await scholarInstitutionId(ctx, args.scholarId)) ?? null,
    };
  },
});

export const checkPracticeMessage = internalAction({
  args: {
    scholarId: v.id("users"),
    skillKey: v.string(),
    // A human-readable label the route already holds (game title, manipulative
    // concept). Falls back to the skill's knowledge-node label.
    topic: v.optional(v.string()),
    messages: v.array(CHAT_MESSAGE),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ alerted: boolean }> => {
    const last = args.messages[args.messages.length - 1];
    if (!last || last.role !== "user") return { alerted: false };
    // NEW RANGE = every user message since the last tutor reply. A client
    // keeps a message whose request failed and sends it again with the next
    // one, so that earlier message was never checked and must be judged now.
    let runStart = args.messages.length;
    while (runStart > 0 && args.messages[runStart - 1].role === "user") runStart -= 1;
    if (
      !args.messages
        .slice(runStart)
        .some((m) => practiceMessageNeedsSafetyCheck(m.content))
    ) {
      return { alerted: false };
    }
    const subject = await ctx.runQuery(
      internal.practiceSafety.practiceSafetySubject,
      { scholarId: args.scholarId },
    );
    if (!subject) return { alerted: false };
    if ((args.attempt ?? 0) === 0) {
      const admitted = await ctx.runMutation(
        internal.practiceSafety.takePracticeSafetyToken,
        { scholarId: args.scholarId },
      );
      if (!admitted) {
        console.warn("[PracticeSafety] Rate limit reached; check skipped");
        return { alerted: false };
      }
    }

    // Only the last few turns of prior context go to the model, each clipped,
    // so a long or forged message array cannot inflate the call. The new
    // range is sent whole: it is what is being judged.
    const contextStart = Math.max(0, runStart - CONTEXT_MAX_MESSAGES);
    const toEntry = (m: { role: "user" | "assistant"; content: string }, i: number) => ({
      id: `m${i}`,
      role: m.role,
      content: m.content,
    });
    const prior = args.messages
      .slice(contextStart, runStart)
      .map((m, i) => ({
        ...toEntry(m, contextStart + i),
        content: m.content.slice(0, CONTEXT_MAX_CHARS_PER_MESSAGE),
      }));
    // The new range is normally one message, or two after a failed request;
    // a longer run is a forged array, so only its tail is judged.
    const rangeStart = Math.max(runStart, args.messages.length - NEW_RANGE_MAX_MESSAGES);
    const newRange = args.messages
      .slice(rangeStart)
      .map((m, i) => ({
        ...toEntry(m, rangeStart + i),
        content: m.content.slice(0, NEW_RANGE_MAX_CHARS_PER_MESSAGE),
      }));
    const userMessage = `PRIOR CONTEXT — context only; NEVER alert from this section:
${buildWelfareTranscript(prior) || "(none)"}

NEW RANGE — check only ${newRange.length === 1 ? "this message" : "these messages"}:
${buildWelfareTranscript(newRange)}`;

    // Only the model call retries; nothing after it repeats the call.
    let response;
    try {
      const { Anthropic } = await import("@anthropic-ai/sdk");
      const anthropic = new Anthropic({ apiKey: requireAnthropicApiKey() });
      response = await anthropic.messages.create({
        model: OBSERVER_MODEL,
        max_tokens: 512,
        system: buildPracticeSafetySystemPrompt(),
        tools: [PRACTICE_SAFETY_TOOL],
        tool_choice: { type: "tool", name: PRACTICE_SAFETY_TOOL.name },
        messages: [{ role: "user", content: userMessage }],
      });
      if (!response.content.some((b) => b.type === "tool_use" && b.name === PRACTICE_SAFETY_TOOL.name)) {
        throw new Error("No record_safety_check tool_use block in response");
      }
    } catch (err) {
      // A failed check must not silently drop a disclosure: retry with
      // backoff, as the meta-observer does. The message text is not logged.
      const message = err instanceof Error ? err.message : String(err);
      const attempt = args.attempt ?? 0;
      if (attempt < RETRY_DELAYS_MS.length) {
        await ctx.scheduler.runAfter(
          RETRY_DELAYS_MS[attempt],
          internal.practiceSafety.checkPracticeMessage,
          { ...args, attempt: attempt + 1 },
        );
      } else {
        console.error(
          `[PracticeSafety] Check failed after ${attempt + 1} attempts: ${message}`,
        );
      }
      return { alerted: false };
    }

    try {
      await recordAnthropicUsage(ctx, {
        source: PRACTICE_SAFETY_USAGE_SOURCE,
        role: ROLES.SCHOLAR,
        institutionId: subject.institutionId,
        model: OBSERVER_MODEL,
        usage: response.usage,
      });
    } catch (err) {
      console.error("[PracticeSafety] Usage record failed (non-fatal):", err);
    }
    const tool = response.content.find(
      (b) => b.type === "tool_use" && b.name === PRACTICE_SAFETY_TOOL.name,
    );
    if (!tool || tool.type !== "tool_use") return { alerted: false };
    const alert = parseWelfareSafetyAlert(
      (tool.input as { safetyAlert?: unknown }).safetyAlert,
    );
    if (!alert) return { alerted: false };
    const sourceId = normalizeWelfareSourceMessageId(alert.sourceMessageId);
    const flagged = newRange.find((m) => m.id === sourceId);
    if (!flagged) {
      // PRIOR CONTEXT can never trigger an alert: each earlier message was
      // judged in the range it arrived in.
      console.warn("[PracticeSafety] Ignoring an alert on a prior message");
      return { alerted: false };
    }
    const alertId = await ctx.runMutation(
      internal.practiceSafety.raisePracticeWelfareAlert,
      {
        scholarId: args.scholarId,
        skillKey: args.skillKey,
        ...(args.topic ? { topic: args.topic } : {}),
        severity: alert.severity,
        ...(alert.category ? { category: alert.category } : {}),
        summary: alert.summary,
        ...(alert.excerpt ? { excerpt: alert.excerpt } : {}),
        scholarMessage: flagged.content,
      },
    );
    return { alerted: alertId !== null };
  },
});

/**
 * Raise the observer's `welfare` alert for a practice chat. Same kind, title,
 * audience and routing; the deep link is the scholar's page because a practice
 * chat has no session page. The quote shown is the scholar's own words: the
 * model's excerpt when it is verbatim in the message, else the message itself.
 */
export const raisePracticeWelfareAlert = internalMutation({
  args: {
    scholarId: v.id("users"),
    skillKey: v.string(),
    topic: v.optional(v.string()),
    severity: v.union(v.literal("critical"), v.literal("warning")),
    category: v.optional(v.string()),
    summary: v.string(),
    excerpt: v.optional(v.string()),
    scholarMessage: v.string(),
  },
  handler: async (ctx, args): Promise<Id<"alerts"> | null> => {
    const scholar = await ctx.db.get(args.scholarId);
    if (!scholar || scholar.role !== ROLES.SCHOLAR) return null;
    const node = args.topic
      ? null
      : await ctx.db
          .query("knowledgeNodes")
          .withIndex("by_nodeKey", (q) => q.eq("nodeKey", args.skillKey))
          .first();
    const skillLabel = args.topic ?? node?.label ?? args.skillKey;
    const modelExcerpt = args.excerpt?.trim();
    const quote =
      modelExcerpt && args.scholarMessage.includes(modelExcerpt)
        ? modelExcerpt
        : args.scholarMessage.trim();
    const clipped =
      quote.length > EXCERPT_MAX_CHARS
        ? `${quote.slice(0, EXCERPT_MAX_CHARS)}…`
        : quote;
    const body = [
      escapeSlackText(args.summary),
      `> ${escapeSlackText(clipped).replace(/\n/g, "\n> ")}`,
      args.category ? `Category: ${escapeSlackText(args.category)}` : null,
      `Practice chat: ${escapeSlackText(skillLabel)}`,
    ]
      .filter(Boolean)
      .join("\n");
    const alertId = await raiseAlert(ctx, {
      kind: "welfare",
      severity: args.severity,
      source: PRACTICE_SAFETY_ALERT_SOURCE,
      audience: "institution",
      title: `Welfare disclosure — ${escapeSlackText(scholar.name ?? "a scholar")}`,
      body,
      scholarId: args.scholarId,
      deepLink: withBase(
        siteUrl(),
        scholarPath(scholarSlug(scholar.username, args.scholarId)),
      ),
      dedupKey: practiceWelfareDedupKey(args.scholarId, args.scholarMessage, args.severity),
    });
    return alertId ?? null;
  },
});
