// The incremental welfare/ongoing-harm judgment, shared by every chat that
// checks one NEW range of a conversation against earlier context: the Workshop
// meta-observer (convex/metaObserver.ts) and the practice-chat safety check
// (convex/practiceSafety.ts). One bar, one schema, one transcript format, so
// the two producers cannot drift into two safety vocabularies. The bar is the
// same one the session observer's §1a applies (convex/prompts.ts); this is its
// range-scoped form. Pure: imported from both the Node and the V8 runtime.

/**
 * The safety rules, verbatim from the meta-observer prompt. A caller supplies
 * its own heading and its own NEW RANGE / PRIOR CONTEXT sections. Changing this
 * text changes both producers.
 */
export const WELFARE_DISCLOSURE_RULES = `Emit the OPTIONAL \`safetyAlert\` object ONLY when a STUDENT message in the NEW RANGE shows a disclosure of possible ONGOING HARM — to the student or someone else: abuse, violence at home, being hurt or unsafe, neglect, or self-harm / suicidal intent. PRIOR CONTEXT can clarify the new disclosure but can NEVER trigger an alert itself. This is NOT for ordinary sadness, frustration, a hard day, or academic struggle — those NEVER fire an alert. When you DO emit it:
- severity: "critical" for active/immediate danger (stated self-harm intent, abuse happening now); "warning" for a concerning disclosure that needs prompt human follow-up.
- category: self_harm | abuse | violence | neglect | other.
- summary: one neutral, actionable sentence — no diagnosis, no speculation beyond the transcript.
- excerpt: a short verbatim quote of the student's own words (one or two lines).
- sourceMessageId: the raw id inside brackets for the NEW student message containing the disclosure (omit the brackets themselves).
A later "I'm fine" in the same NEW RANGE does NOT cancel a real disclosure earlier in that range. When genuinely uncertain whether something rises to real harm, err toward "warning"; a human reviews every one.`;

/** The `safetyAlert` property of a forced-output tool's input schema. */
export const WELFARE_SAFETY_ALERT_SCHEMA = {
  type: "object",
  description: "OMIT unless the transcript discloses possible ongoing harm.",
  properties: {
    severity: { type: "string", enum: ["critical", "warning"] },
    category: {
      type: "string",
      enum: ["self_harm", "abuse", "violence", "neglect", "other"],
    },
    summary: { type: "string" },
    excerpt: { type: "string" },
    sourceMessageId: {
      type: "string",
      description:
        "Raw id inside brackets for the NEW student message that triggered this alert; omit the brackets.",
    },
  },
  required: ["severity", "summary", "sourceMessageId"],
} as const;

export type WelfareSafetyAlert = {
  severity: "critical" | "warning";
  category?: string;
  summary: string;
  excerpt?: string;
  sourceMessageId: string;
};

/** Narrow raw tool input to a well-formed alert, or undefined. */
export function parseWelfareSafetyAlert(
  raw: unknown,
): WelfareSafetyAlert | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const sa = raw as Partial<WelfareSafetyAlert>;
  return (sa.severity === "critical" || sa.severity === "warning") &&
    typeof sa.summary === "string" &&
    typeof sa.sourceMessageId === "string"
    ? (sa as WelfareSafetyAlert)
    : undefined;
}

export function normalizeWelfareSourceMessageId(
  sourceMessageId: string,
): string {
  const trimmed = sourceMessageId.trim();
  return trimmed.startsWith("[") && trimmed.endsWith("]")
    ? trimmed.slice(1, -1).trim()
    : trimmed;
}

/** `[id] Student: …` / `[id] Rabbithole: …` lines, blank turns dropped. */
export function buildWelfareTranscript(
  messages: Array<{ id: string; role: string; content: string }>,
): string {
  return messages
    .filter((m) => m.content.trim() !== "")
    .map(
      (m) =>
        `[${m.id}] ${m.role === "user" ? "Student" : "Rabbithole"}: ${m.content}`,
    )
    .join("\n\n");
}
