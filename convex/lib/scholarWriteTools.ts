// Bot DRY Layer 4 — the shared *scholar-record write* toolset.
//
// Layer 3 (lib/scholarReadTools.ts) shares the read-only scholar lookups.
// This file is its write-side sibling: every teacher-facing bot stream
// (the in-app Curriculum Assistant via /aide-stream, the Slack bot, and
// the OAuth MCP connector) builds the SAME scholar-record write tools from
// here, so a teacher can do through ANY bot what they do on the scholar
// page — log an observation, add a report, edit the dossier, set a reading
// level, fix a profile, reset a password/passkey, upload a cognitive
// assessment or a portfolio work-sample, even delete a scholar.
//
// Gating (mirrors the in-app mutations these wrap):
//   learning record  (observation/report/dossier/reading level)  teacher/admin
//   calculator license grant / revoke                            teacher/admin
//   profile / password / passkey reset                           scholar-admin
//   delete_scholar                                               admin
//   document / portfolio upload                                  teacher/admin
//
// SURFACE gating: the credential-bearing + destructive tools
// (reset_scholar_password, reset_scholar_passkeys, delete_scholar) and the
// file-upload tools are built ONLY for a "private" surface (the in-app
// teacher session, a Slack DM, or MCP) — never a shared Slack channel,
// where a returned PIN or an accidental delete would be a privacy/safety
// failure. Same defense style as Slack's original DM-only gating.
//
// All writes resolve a scholar by NAME through the shared resolver (with its
// empty-query guard), and run through internal mutations that take an
// explicit callerUserId — the bot acts on behalf of a mapped user, not a
// Convex Auth identity. The role gate here picks WHICH tools; the resolver
// (and, for restricted callers, allowedScholarIds upstream) picks WHOSE data.

import { ConvexError } from "convex/values";
import type { ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  isTeacherRole,
  isScholarAdminRole,
  isPlatformAdminRole,
  type Role,
} from "./roles";
import { matchScholarByName, resolveScholarByName } from "./scholarReadTools";
import type { AideEmit } from "./aideStream";
import {
  isReadLevel,
  isWriteMode,
  type ReadLevel,
  type WriteMode,
} from "./readingLevels";
import { withBase, scholarPath, siteUrl } from "./channels";
import { MCP_UPLOAD_PUBLIC_PATH, mimeTypeForFileName } from "./mcpUploadLinks";
import { legacySectionNotes, reportBody, REPORT_SECTION_KEY, reportTitle } from "./parentReport";
import { selRatingLines } from "../../shared/selRubric";

/** Where the conversation lives — gates the sensitive/destructive tools. */
export type WriteSurface = "private" | "channel";

/** How a file reaches the upload tools (see makeScholarWriteTools opts). */
export type FileIntake = "attached" | "uploadLink";

/** A file the teacher attached to this chat turn, already in Convex storage. */
export type AttachedFile = {
  storageId: Id<"_storage">;
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
};

const WHOLE_CHILD_CATEGORY_LABELS = {
  execFunction: "executive function",
  socialEmotional: "social-emotional growth",
  collaboration: "collaboration & character",
  passions: "passions & quests",
  other: "other",
} as const;

const scholarNameProp = {
  type: "string" as const,
  description: "The scholar's name (case-insensitive partial match)",
};

/**
 * Build the shared scholar-write tools, closed over the calling stream's
 * action `ctx`, its SSE `emit`, the caller's role + id, the surface, and any
 * files attached to this turn. Returns an array of betaTools the caller
 * spreads into its toolset. Self-filters by role + surface, so a caller can
 * always spread the full result.
 */
export async function makeScholarWriteTools(
  ctx: ActionCtx,
  emit: AideEmit,
  opts: {
    role: Role | null | undefined;
    callerUserId: Id<"users">;
    surface: WriteSurface;
    attachedFiles?: AttachedFile[];
    // "" = relative (in-app), siteUrl() = absolute (Slack / external).
    linkBase?: string;
    /** Proven by an institution-scoped school:operations grant upstream. */
    hasSchoolOperationsAccess?: boolean;
    /** The grant-derived scholar set; every name lookup stays inside it. */
    allowedScholarIds?: Set<Id<"users">>;
    /** The turn's institution lens (in-app `?inst=`); new accounts land there. */
    institutionScope?: string;
    /** How a file reaches the upload tools. "attached" (default): the turn's
     *  attachments or a Slack DM storageRef. "uploadLink": the MCP connector,
     *  whose client holds the file and gets a one-time upload link instead. */
    fileIntake?: FileIntake;
  },
) {
  const {
    role,
    callerUserId,
    surface,
    attachedFiles = [],
    linkBase = "",
    hasSchoolOperationsAccess = false,
    allowedScholarIds,
    institutionScope,
    fileIntake = "attached",
  } = opts;
  const { betaTool } = await import(
    "@anthropic-ai/sdk/helpers/beta/json-schema"
  );

  const isTeacher = isTeacherRole(role); // teacher | school/platform admin
  const isScholarAdmin =
    isScholarAdminRole(role) || hasSchoolOperationsAccess;
  const isAdmin = isPlatformAdminRole(role); // platform admin only
  const isPrivate = surface === "private";

  const resolve = (name: string) =>
    resolveScholarByName(ctx, name, allowedScholarIds);
  const scholarLink = (id: string) =>
    withBase(linkBase, scholarPath(id));

  /**
   * Strict variant for writes with a physical side effect (the calculator
   * license prints a card): a partial name that fits several scholars is
   * refused with the candidates instead of first-substring-wins.
   */
  const resolveStrict = async (
    name: string,
  ): Promise<{ id: string; name: string } | string> => {
    const { scholars } = await ctx.runQuery(
      internal.curriculumAssistant.listScholarsInternal,
      {
        includeProgramGuests: true,
        ...(allowedScholarIds
          ? { allowedScholarIds: [...allowedScholarIds] }
          : {}),
      },
    );
    const visible = allowedScholarIds
      ? scholars.filter((s) => allowedScholarIds.has(s.id as Id<"users">))
      : scholars;
    const m = matchScholarByName(name, visible);
    if (m.kind === "match") return m.scholar;
    if (m.kind === "none") return `No scholar found matching "${name}".`;
    return `"${name}" matches more than one scholar (${m.candidates
      .map((c) => c.name)
      .join(", ")}). Ask the teacher which one they mean; nothing was changed.`;
  };

  /**
   * Resolve which attached file a tool should act on. Prefers an explicit
   * storageRef (the Slack DM transcript surfaces `storageRef=<id>`), then a
   * fileName match among this turn's attachments, then the lone attachment.
   */
  const resolveFile = (input: {
    storageRef?: string;
    fileName?: string;
  }):
    | { ok: true; file: { storageId: Id<"_storage">; mimeType?: string; sizeBytes?: number; fileName?: string } }
    | { ok: false; message: string } => {
    if (input.storageRef) {
      const match = attachedFiles.find((f) => f.storageId === input.storageRef);
      return {
        ok: true,
        file: {
          storageId: input.storageRef as Id<"_storage">,
          mimeType: match?.mimeType,
          sizeBytes: match?.sizeBytes,
          fileName: match?.fileName ?? input.fileName,
        },
      };
    }
    if (attachedFiles.length === 0) {
      return {
        ok: false,
        message:
          "No file is attached to this message. Attach the file first (the + button in the Chat composer, or a Slack DM attachment), then call this tool — or do it from the main Chat tab if this surface has no attach button.",
      };
    }
    if (input.fileName) {
      const m = attachedFiles.find((f) => f.fileName === input.fileName);
      if (!m)
        return {
          ok: false,
          message: `No attached file named "${input.fileName}". Attached: ${attachedFiles
            .map((f) => f.fileName)
            .join(", ")}.`,
        };
      return { ok: true, file: { ...m } };
    }
    if (attachedFiles.length === 1)
      return { ok: true, file: { ...attachedFiles[0] } };
    return {
      ok: false,
      message: `Multiple files are attached (${attachedFiles
        .map((f) => f.fileName)
        .join(", ")}). Pass fileName to pick one.`,
    };
  };

  const tools = [];

  // ── add_scholar_observation — teacher/admin, any surface ──────────────
  if (isTeacher) {
    tools.push(
      betaTool({
        name: "add_scholar_observation",
        description:
          "Record a teacher observation about a scholar — praise, concern, suggestion, intervention, or a neutral note. This is also the one tool for brief Whole Child inputs: tag `category` when the take is about executive function, social-emotional growth, collaboration & character, or passions & quests; use type `note` when it has no praise/concern valence. The observation lands on the scholar's record and category-tagged observations also pool into the team's Whole Child meeting. " +
          "Routine attendance states (present, absent, tardy, appointment, or early release) and attendance corrections are administrative attendance, NOT observations or concerns; use set_attendance instead. " +
          "This logs the TEACHER's observation, in their voice and judgment — you are a SCRIBE, not the author. Only record what the teacher tells you to (or explicitly approves); NEVER compose, infer, editorialize, or volunteer an observation of your own. Your own read of a scholar is not a teacher observation and must never land in this human-authored record (the AI's assessments live in the separate observer channel). " +
          "Set `weight` to 'major' ONLY when the teacher's language signals it matters for the child's profile (\"this is a big one\", \"for his record\", a milestone, or an incident with follow-up actions); otherwise leave it 'minor' (the default). ALWAYS state which weight you chose in your reply so a mislabel is caught in the moment. " +
          "Confirm the scholar + note with the teacher before logging unless their message already states both unambiguously.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            type: {
              type: "string" as const,
              enum: ["praise", "concern", "suggestion", "intervention", "note"] as const,
              description:
                "The observation type. Use note for a neutral take with no praise/concern valence.",
            },
            note: {
              type: "string" as const,
              description: "The observation text, as it should appear on the record",
            },
            weight: {
              type: "string" as const,
              enum: ["minor", "major"] as const,
              description:
                "Claim-strength for the evidence binder. 'major' = worth surfacing first in the child's assessment record; 'minor' (default) = routine texture. Infer from the teacher's language; explicit words win.",
            },
            category: {
              type: "string" as const,
              enum: ["execFunction", "socialEmotional", "collaboration", "passions", "other"] as const,
              description:
                "Optional Whole Child tag: execFunction = organization/planning/self-start; socialEmotional = feelings, regulation, growth; collaboration = character, community, working with others; passions = quests, interests, extended learning; other = a Whole Child take outside those categories.",
            },
          },
          required: ["scholarName", "type", "note"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          const weight = input.weight === "major" ? "major" : "minor";
          const period = input.category
            ? await ctx.runQuery(internal.reportingPeriods.currentInternal, {
                scholarId: scholar.id as Id<"users">,
              })
            : null;
          await ctx.runMutation(internal.teacherAide.addScholarObservation, {
            teacherId: callerUserId,
            scholarId: scholar.id as Id<"users">,
            note: input.note,
            type: input.type as
              | "praise"
              | "concern"
              | "suggestion"
              | "intervention"
              | "note",
            weight,
            periodId: period?._id,
            category: input.category as
              | "execFunction"
              | "socialEmotional"
              | "collaboration"
              | "passions"
              | "other"
              | undefined,
          });
          const categoryLabel = input.category
            ? WHOLE_CHILD_CATEGORY_LABELS[input.category]
            : undefined;
          const categoryTail = categoryLabel
            ? ` · Whole Child: ${categoryLabel}`
            : "";
          emit({
            toolComplete: {
              name: "add_scholar_observation",
              result: `Logged ${weight} ${input.type} for ${scholar.name}${categoryTail}`,
            },
          });
          const majorTail =
            weight === "major"
              ? " Want to add any follow-up context?"
              : ' Say "make it major" if it belongs in their profile.';
          const wholeChildTail = categoryLabel
            ? ` Tagged **${categoryLabel}** for Whole Child.`
            : "";
          return `Logged as a **${weight}** ${input.type} observation for ${scholar.name}.${wholeChildTail}${majorTail} ${scholarLink(scholar.id)}`;
        },
      }),
    );

    // ── set_scholar_goal — teacher/admin, any surface ─────────────────────
    tools.push(
      betaTool({
        name: "set_scholar_goal",
        description:
          "Set a learning goal WITH/for a scholar (the getting-to-know-you goal-setting weeks, or a Goal for Continued Growth). Goals are long-lived — they outlive a quest — and an active goal is gently surfaced to the tutor. " +
          "Only record a goal the teacher (ideally together with the scholar) actually decided on — you are a scribe, not the author. Prefer the scholar's own words for the title.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            title: { type: "string" as const, description: "The goal, in the scholar's own words if possible." },
            description: { type: "string" as const, description: "Optional detail / how they'll pursue it." },
            kind: {
              type: "string" as const,
              enum: ["academic", "personal", "habit", "hobby"] as const,
              description: "academic = a subject/skill; personal = about them as a person; habit = a working habit; hobby = an interest to pursue.",
            },
          },
          required: ["scholarName", "title", "kind"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          await ctx.runMutation(internal.scholarGoals.createForScholarInternal, {
            scholarId: scholar.id as Id<"users">,
            createdBy: callerUserId,
            title: input.title,
            description: input.description,
            kind: input.kind as "academic" | "personal" | "habit" | "hobby",
            origin: "goalWeek",
          });
          emit({
            toolComplete: { name: "set_scholar_goal", result: `Goal set for ${scholar.name}` },
          });
          return `Set an active ${input.kind} goal for ${scholar.name}: "${input.title}". It'll show in their My Learning and gently reach the tutor. ${scholarLink(scholar.id)}`;
        },
      }),
    );

    // ── record_goal_checkin — teacher/admin, any surface ──────────────────
    tools.push(
      betaTool({
        name: "record_goal_checkin",
        description:
          "Log a moment of progress against one of a scholar's active goals (\"Kai finally built his solar oven\"). Match the goal by a few words of its title. If no active goal matches, say so rather than guessing.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            goalTitle: { type: "string" as const, description: "A few words from the goal's title to match it." },
            note: { type: "string" as const, description: "What happened — the progress moment." },
          },
          required: ["scholarName", "goalTitle", "note"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          const goal = await ctx.runQuery(
            internal.scholarGoals.findActiveByTitleInternal,
            { scholarId: scholar.id as Id<"users">, titleQuery: input.goalTitle },
          );
          if (!goal)
            return `I couldn't find one active goal for ${scholar.name} matching "${input.goalTitle}". Check the goal title in their My Learning.`;
          await ctx.runMutation(internal.scholarGoals.recordCheckinInternal, {
            goalId: goal._id,
            note: input.note,
            authorType: "teacher",
          });
          emit({
            toolComplete: {
              name: "record_goal_checkin",
              result: `Goal check-in for ${scholar.name}`,
            },
          });
          return `Logged a check-in on "${goal.title}" for ${scholar.name}. ${scholarLink(scholar.id)}`;
        },
      }),
    );

    // ── Parent REPORT tools (read/write a scholar's report for a class) ──
    // A report is one parent-facing prose body per class (or "SEL"), the
    // same text the Reports composer edits (lib/parentReport.ts). The teacher
    // directs the writing from the bot panel; Reports can also draft it.
    const currentPeriod = async (scholarId: string) =>
      ctx.runQuery(internal.reportingPeriods.currentInternal, {
        scholarId: scholarId as Id<"users">,
      });

    tools.push(
      betaTool({
        name: "get_scholar_report",
        description:
          "Read a scholar's parent report(s) for the current reporting period: one prose report per class plus one for SEL, with its status. Bracketed text like [a moment from class] is a placeholder the teacher still has to fill. Use this to see what's written before you help the teacher revise it. Pair it with the get_scholar_* evidence tools to ground the writing.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            subject: { type: "string" as const, description: "Class name (e.g. Science), or SEL. Omit to list all this scholar's reports this period." },
          },
          required: ["scholarName"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          const period = await currentPeriod(scholar.id);
          if (!period) return "There's no open reporting period right now.";
          const reports = await ctx.runQuery(internal.courseNarratives.getForBot, {
            scholarId: scholar.id as Id<"users">,
            periodId: period._id,
            subject: input.subject,
          });
          if (reports.length === 0)
            return `No report started yet for ${scholar.name}${input.subject ? ` in ${input.subject}` : ""} this period. Use write_report to begin one.`;
          const parts = reports.map((r) => {
            const body = reportBody(r.sections).trim();
            const notes = legacySectionNotes(r.sections)
              .map((s) => `  • ${s.title}: ${s.body}`)
              .join("\n");
            // The rubric's words, as the drafter reads them: never the number
            // or the level's name, since this tool's caller can write the report.
            const { rated, notSeen } = selRatingLines(r.selRatings ?? []);
            const ratings = [
              ...rated.map((l) => `  • ${l}`),
              ...(notSeen.length ? [`  • Not seen enough yet (leave out of the report): ${notSeen.join(", ")}`] : []),
            ].join("\n");
            return `### ${reportTitle(r.subject)} (${r.status})\n${body || "(no report text yet)"}${ratings ? `\n\nThe teacher's SEL ratings, in the rubric's words, strongest first (build the SEL report on these):\n${ratings}` : ""}${notes ? `\n\nEarlier teacher notes:\n${notes}` : ""}`;
          });
          return parts.join("\n\n");
        },
      }),
    );

    tools.push(
      betaTool({
        name: "write_report",
        description:
          "Write (replace) a scholar's parent report for one class, or for SEL. It is ONE prose report for parents, about 180 to 240 words in two paragraphs: growth this term with specific skills and examples, then next steps; connect it to any goals the family shared. An SEL report rests on the teacher's SEL ratings (get_scholar_report), staff notes and what people saw; never base it on the scholar's sessions with the tutor or on anything read from them (signals, mastery, transcripts). Only write what the TEACHER asked for or approved, in their voice, grounded in the evidence tools. Never invent a detail: where the evidence is missing, write a bracketed placeholder such as [a moment from class] for the teacher to fill. The teacher edits and publishes it in Reports.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            subject: { type: "string" as const, description: "Class name (e.g. Science), or SEL." },
            text: { type: "string" as const, description: "The full report prose, in the teacher's voice." },
          },
          required: ["scholarName", "subject", "text"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          const period = await currentPeriod(scholar.id);
          if (!period) return "There's no open reporting period right now.";
          let narrativeId: Id<"courseNarratives">;
          try {
            narrativeId = await ctx.runMutation(internal.courseNarratives.openInternal, {
              scholarId: scholar.id as Id<"users">,
              teacherId: callerUserId,
              periodId: period._id,
              subject: input.subject,
            });
          } catch (e) {
            // A class with no report of its own is refused in plain words.
            if (e instanceof ConvexError && typeof e.data === "string") return e.data;
            throw e;
          }
          const res = await ctx.runMutation(internal.courseNarratives.setSectionInternal, {
            narrativeId,
            key: REPORT_SECTION_KEY,
            body: input.text,
          });
          if (!res.written)
            return `I left ${scholar.name}'s ${input.subject} report unchanged. ${res.reason} ${scholarLink(scholar.id)}`;
          emit({ toolComplete: { name: "write_report", result: `Wrote the ${input.subject} report for ${scholar.name}` } });
          return `Updated ${scholar.name}'s ${input.subject} report. The teacher can review, fill any placeholders, and publish it in Reports. ${scholarLink(scholar.id)}`;
        },
      }),
    );

    // ── add_scholar_report — teacher/admin ──────────────────────────────
    tools.push(
      betaTool({
        name: "add_scholar_report",
        description:
          "Add a dated teacher report (a narrative note with a title) to a scholar's record. It's saved as a teacher-authored text document in the scholar's Documents, exactly like the 'Add report' action on their page, and a redacted version informs the tutor. Use for write-ups longer than a quick observation (a conference summary, a progress narrative). " +
          "Like observations, this is the TEACHER's write-up — you are transcribing their words/judgment, not authoring your own. Only record what the teacher gives you or explicitly approves; don't invent or editorialize a report they didn't ask for.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            title: {
              type: "string" as const,
              description: "Short report title (e.g., \"Q2 Progress\", \"Parent conference\")",
            },
            content: {
              type: "string" as const,
              description: "The report body — plain prose or markdown.",
            },
          },
          required: ["scholarName", "title", "content"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          await ctx.runMutation(internal.teacherAide.addScholarReport, {
            teacherId: callerUserId,
            scholarId: scholar.id as Id<"users">,
            title: input.title,
            content: input.content,
          });
          emit({
            toolComplete: {
              name: "add_scholar_report",
              result: `Added report "${input.title}" for ${scholar.name}`,
            },
          });
          return `Report "${input.title}" added to ${scholar.name}'s Documents. ${scholarLink(scholar.id)}`;
        },
      }),
    );

    // ── update_scholar_dossier — teacher/admin ──────────────────────────
    tools.push(
      betaTool({
        name: "update_scholar_dossier",
        description:
          "Update a scholar's dossier — the teacher-/observer-authored learning notes. mode=\"append\" adds a dated block (the safe default); mode=\"replace\" overwrites the WHOLE dossier and discards history, so only use replace when the teacher explicitly asks to rewrite it. Always confirm a replace before calling. " +
          "When you write here you are transcribing the TEACHER's note — write what they gave you, don't invent, infer, or editorialize dossier content of your own.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            content: { type: "string" as const, description: "The note text." },
            mode: {
              type: "string" as const,
              enum: ["append", "replace"] as const,
              description: "append (default, safe) or replace (overwrites all dossier history)",
            },
          },
          required: ["scholarName", "content"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          const mode = input.mode === "replace" ? "replace" : "append";
          await ctx.runMutation(internal.teacherAide.updateScholarDossier, {
            scholarId: scholar.id as Id<"users">,
            content: input.content,
            mode,
          });
          emit({
            toolComplete: {
              name: "update_scholar_dossier",
              result: `Dossier ${mode === "replace" ? "replaced" : "updated"} for ${scholar.name}`,
            },
          });
          return `Dossier ${mode === "replace" ? "replaced" : "appended"} for ${scholar.name}. ${scholarLink(scholar.id)}`;
        },
      }),
    );

    // ── set_scholar_reading_level — teacher/admin ───────────────────────
    tools.push(
      betaTool({
        name: "set_scholar_reading_level",
        description:
          "Set (or clear) a scholar's levels. A scholar has three: TALK (readingLevel) — the grade band the tutor talks at: \"K\", a grade with an optional tenth (\"3\", \"5.4\"), or \"college\"; READ (readLevel) — how the tutor's words reach them: \"listener\" (can't read yet; the tutor speaks first, voice-first), \"beginner\" (decoding, not fluent) or \"reader\"; WRITE (writeMode) — how their words get in: \"own\" (types on their own) or \"voice\" (dictates with the mic; the tutor never asks them to type). Pass only the levels to change; \"none\" clears one back to its default (talk unset, reader, own). Only set a level a teacher has decided on — never from your own estimate. Records a teacher-sourced history entry per change.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            readingLevel: {
              type: "string" as const,
              description: "TALK level: \"K\", a grade like \"3\" or \"5.4\", \"college\", or \"none\" to clear.",
            },
            readLevel: {
              type: "string" as const,
              enum: ["listener", "beginner", "reader", "none"] as const,
              description: "READ level, or \"none\" to clear (= reader).",
            },
            writeMode: {
              type: "string" as const,
              enum: ["own", "voice", "none"] as const,
              description: "WRITE mode, or \"none\" to clear (= own).",
            },
          },
          required: ["scholarName"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          // undefined = leave alone; null = clear.
          const parse = (raw: string | undefined): string | null | undefined => {
            if (raw === undefined) return undefined;
            const t = raw.trim();
            return t.toLowerCase() === "none" || t === "" ? null : t;
          };
          const talk = parse(input.readingLevel);
          const read = parse(input.readLevel);
          const write = parse(input.writeMode);
          if (talk === undefined && read === undefined && write === undefined) {
            return "Pass at least one of readingLevel, readLevel or writeMode.";
          }
          if (read != null && !isReadLevel(read)) {
            return `Invalid readLevel "${read}". Use listener, beginner, reader, or none.`;
          }
          if (write != null && !isWriteMode(write)) {
            return `Invalid writeMode "${write}". Use own, voice, or none.`;
          }
          try {
            await ctx.runMutation(internal.teacherAide.setScholarReadingLevel, {
              callerUserId,
              scholarId: scholar.id as Id<"users">,
              readingLevel: talk,
              readLevel: read as ReadLevel | null | undefined,
              writeMode: write as WriteMode | null | undefined,
            });
          } catch (e) {
            return e instanceof Error ? e.message : String(e);
          }
          const said = (label: string, value: string | null | undefined) =>
            value === undefined
              ? null
              : value === null
                ? `${label} cleared`
                : `${label} → ${value}`;
          const summary = [
            said("talk level", talk),
            said("read", read),
            said("write", write),
          ]
            .filter((s): s is string => s !== null)
            .join(", ");
          emit({
            toolComplete: {
              name: "set_scholar_reading_level",
              result: `${scholar.name}: ${summary}`,
            },
          });
          return `Updated ${scholar.name}: ${summary}.`;
        },
      }),
    );

    // ── grant / revoke_calculator_license — teacher/admin, any surface ──
    // The same shared path as the Grant button on /teacher/math-skills
    // (calculatorLicenses.ts). Not sensitive, so not surface-gated.
    tools.push(
      betaTool({
        name: "grant_calculator_license",
        description:
          "Grant a scholar their Calculator License. Use it when a teacher says a scholar passed the proctored paper Calculator License Test, or asks to give them the license. Granting is the teacher's call: there is no score and no readiness gate, so never ask for one or check Fast Math first. Granting prints a physical license card (at schools with the card printer) and shows the scholar a celebration on their iPad. " +
          "Every license needs an expiration date the TEACHER chooses: if they haven't said when it expires, ask them — never pick a date yourself. " +
          "If the scholar already holds a license, this does NOT re-grant; it returns who granted it and when. Pass rerecord=true only after the teacher confirms they want it re-recorded, because that reprints the card.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            rerecord: {
              type: "boolean" as const,
              description:
                "Re-record an EXISTING license (new date and issuer, reprints the card). Only after the teacher explicitly confirms.",
            },
            expiresOn: {
              type: "string" as const,
              description:
                "The date the license expires, as YYYY-MM-DD, exactly as the teacher stated it. Must be after today. Omit it if the teacher hasn't given one (the tool will say to ask).",
            },
          },
          required: ["scholarName"] as const,
        },
        run: async (input) => {
          const scholar = await resolveStrict(input.scholarName);
          if (typeof scholar === "string") return scholar;
          let res;
          try {
            res = await ctx.runMutation(internal.calculatorLicenses.grantForCaller, {
              callerUserId,
              scholarId: scholar.id as Id<"users">,
              rerecord: input.rerecord === true,
              ...(input.expiresOn ? { expiresOn: input.expiresOn } : {}),
            });
          } catch (e) {
            return e instanceof Error ? e.message : String(e);
          }
          if (res.status === "needs_expiry") {
            return `Not granted yet: every calculator license needs an expiration date. Ask the teacher when ${res.scholarName}'s license should expire, then call again with expiresOn.`;
          }
          const by = res.issuedByName ? ` by ${res.issuedByName}` : "";
          const expires = res.expiresOn ? `, expires ${res.expiresOn}` : "";
          if (res.status === "already_licensed") {
            return `${res.scholarName} already has a calculator license (granted ${res.issuedOn}${by}${expires}). Nothing changed. Re-recording it would reprint the card; only call again with rerecord=true if the teacher confirms. ${scholarLink(scholar.id)}`;
          }
          const verb = res.status === "rerecorded" ? "Re-recorded" : "Granted";
          emit({
            toolComplete: {
              name: "grant_calculator_license",
              result: `${verb} calculator license for ${res.scholarName}`,
            },
          });
          const card = res.printsCard ? " The license card is printing." : "";
          return `${verb} ${res.scholarName}'s calculator license on ${res.issuedOn}${by}${expires}.${card} They'll see a celebration on their iPad. ${scholarLink(scholar.id)}`;
        },
      }),
    );

    tools.push(
      betaTool({
        name: "revoke_calculator_license",
        description:
          "Remove a scholar's Calculator License that was granted by mistake (deletes the license and its badge). Confirm the scholar with the teacher and get an explicit yes before calling.",
        inputSchema: {
          type: "object" as const,
          properties: { scholarName: scholarNameProp },
          required: ["scholarName"] as const,
        },
        run: async (input) => {
          const scholar = await resolveStrict(input.scholarName);
          if (typeof scholar === "string") return scholar;
          let res;
          try {
            res = await ctx.runMutation(internal.calculatorLicenses.revokeForCaller, {
              callerUserId,
              scholarId: scholar.id as Id<"users">,
            });
          } catch (e) {
            return e instanceof Error ? e.message : String(e);
          }
          if (!res.removed) {
            return `${scholar.name} has no calculator license, so there was nothing to remove.`;
          }
          emit({
            toolComplete: {
              name: "revoke_calculator_license",
              result: `Removed calculator license for ${scholar.name}`,
            },
          });
          return `Removed ${scholar.name}'s calculator license. ${scholarLink(scholar.id)}`;
        },
      }),
    );
  }

  // ── update_scholar_profile — scholar-admin ────────────────────────────
  if (isScholarAdmin) {
    tools.push(
      betaTool({
        name: "update_scholar_profile",
        description:
          "Update a scholar's account profile — their display name and/or date of birth (YYYY-MM-DD). Only the fields you pass change. Confirm with the teacher before renaming (the name shows everywhere).",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            name: {
              type: "string" as const,
              description: "New display name (omit to leave unchanged).",
            },
            dateOfBirth: {
              type: "string" as const,
              description: "Date of birth as YYYY-MM-DD (omit to leave unchanged).",
            },
          },
          required: ["scholarName"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          if (input.name === undefined && input.dateOfBirth === undefined) {
            return "Nothing to update — pass a new name and/or dateOfBirth.";
          }
          try {
            await ctx.runMutation(internal.teacherAide.updateScholarProfile, {
              scholarId: scholar.id as Id<"users">,
              name: input.name,
              dateOfBirth: input.dateOfBirth,
            });
          } catch (e) {
            return e instanceof Error ? e.message : String(e);
          }
          emit({
            toolComplete: {
              name: "update_scholar_profile",
              result: `Updated profile for ${scholar.name}`,
            },
          });
          return `Profile updated for ${scholar.name}. ${scholarLink(scholar.id)}`;
        },
      }),
    );
  }

  // ── reset_scholar_password — scholar-admin, PRIVATE only ───────────────
  if (isScholarAdmin && isPrivate) {
    tools.push(
      betaTool({
        name: "reset_scholar_password",
        description:
          "Reset a SCHOLAR's sign-in: returns a one-time link the scholar opens (on their iPad) to set a new PIN, then signs in. For the 'kid forgot their PIN' moment. Setting the new PIN signs them out of old sessions; the link is a credential — ALWAYS confirm the resolved scholar with the teacher before issuing it.",
        inputSchema: {
          type: "object" as const,
          properties: { scholarName: scholarNameProp },
          required: ["scholarName"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          const result = await ctx.runMutation(
            internal.slackAdminOps.issueScholarPinLink,
            { callerUserId, scholarId: scholar.id as Id<"users"> },
          );
          if (!result.ok) return result.message;
          emit({
            toolComplete: {
              name: "reset_scholar_password",
              result: `Issued a PIN reset link for ${scholar.name}`,
            },
          });
          return `Here's a one-time PIN reset link for ${scholar.name} (username "${result.username ?? "(no username)"}"). Open it on their iPad to set a new PIN, then they sign in with it:\n${result.url}`;
        },
      }),
    );

    // ── reset_scholar_passkeys — scholar-admin, PRIVATE only ─────────────
    tools.push(
      betaTool({
        name: "reset_scholar_passkeys",
        description:
          "Remove ALL of a scholar's registered passkeys — the recovery for 'the kid can't get past the passkey prompt on this device'. They can re-enroll a new passkey afterward, or sign in with their password. Confirm the scholar with the teacher first.",
        inputSchema: {
          type: "object" as const,
          properties: { scholarName: scholarNameProp },
          required: ["scholarName"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          let removed = 0;
          try {
            const r = await ctx.runMutation(
              internal.teacherAide.resetScholarPasskeys,
              { scholarId: scholar.id as Id<"users"> },
            );
            removed = r.removed;
          } catch (e) {
            return e instanceof Error ? e.message : String(e);
          }
          emit({
            toolComplete: {
              name: "reset_scholar_passkeys",
              result: `Removed ${removed} passkey(s) for ${scholar.name}`,
            },
          });
          return `Removed ${removed} passkey(s) for ${scholar.name}. They can re-enroll or use their password.`;
        },
      }),
    );
  }

  // ── create_scholar_account — scholar-admin, PRIVATE only ──────────────
  // The directory's Add scholar button, for an agent: a new child's account
  // (a discovery visit, a new enrolment). Same core (users.createScholarAs).
  // Unlike the button, it can start a discovery-visit account as a Visitor,
  // so the child never counts as enrolled, even before anyone edits them.
  if (isScholarAdmin && isPrivate) {
    tools.push(
      betaTool({
        name: "create_scholar_account",
        description:
          "Create a new SCHOLAR account at your school — the same as Add scholar in the school directory. Use it when a child who isn't in Rabbithole yet needs an account (a discovery visit, a new enrolment). For a child's discovery visit, set visitor: true: the account is marked Visitor, so the child can sign in and join a class for the day but isn't counted as one of the school's enrolled scholars (staff roundups, write-ups, form dashboards, family sharing). Leave it off for a child who is enrolling, and ask if you can't tell which it is. A Rabbithole admin can later change a visitor to Enrolled from Participation on the scholar's profile. The account starts in no group, on no assignment and with no iPad: follow up with update_group_membership, add_assignment_scholars and reassign_managed_device as asked. Before calling, tell the person the exact name and username you will use, and whether it is a visitor account, and get a yes. It refuses when a scholar with that name already exists unless createAnyway is true. The scholar signs in on a managed iPad through the iPad's claim, so no password is needed; reset_scholar_password issues a PIN link if one is.",
        inputSchema: {
          type: "object" as const,
          properties: {
            name: {
              type: "string" as const,
              description: "The child's display name, e.g. 'Hoku Makani'.",
            },
            username: {
              type: "string" as const,
              description:
                "Optional sign-in username (letters, numbers, dot, dash, underscore). Omit to create the account without one.",
            },
            visitor: {
              type: "boolean" as const,
              description:
                "True when the account is for a child's discovery visit (visiting, not enrolled). Omit for a child who is enrolling.",
            },
            createAnyway: {
              type: "boolean" as const,
              description:
                "Set true only after the person confirmed this is a different child from an existing scholar with the same name.",
            },
          },
          required: ["name"] as const,
        },
        run: async (input) => {
          const name = input.name.trim();
          if (!name) return "Give the child's name.";
          if (!input.createAnyway) {
            const { scholars } = await ctx.runQuery(
              internal.curriculumAssistant.listScholarsInternal,
              {
                includeProgramGuests: true,
                ...(allowedScholarIds
                  ? { allowedScholarIds: [...allowedScholarIds] }
                  : {}),
              },
            );
            // Exact (case/space-insensitive) name only: a partial match
            // ("Ana" in "Hana") would refuse most new children.
            const key = name.toLowerCase().replace(/\s+/g, " ");
            const existing = scholars.filter(
              (c) =>
                (!allowedScholarIds || allowedScholarIds.has(c.id as Id<"users">)) &&
                c.name.trim().toLowerCase().replace(/\s+/g, " ") === key,
            );
            if (existing.length > 0) {
              return `A scholar named "${existing[0].name}" already exists. Nothing was created. If this is a different child, confirm with the person and call again with createAnyway: true.`;
            }
          }
          let created: {
            scholarId: string;
            name: string;
            username: string | null;
            visitor: boolean;
          };
          try {
            created = await ctx.runMutation(
              internal.teacherAide.createScholarAsCaller,
              {
                callerUserId,
                name,
                username: input.username,
                scope: institutionScope,
                ...(input.visitor ? { visitor: true } : {}),
              },
            );
          } catch (e) {
            return `${(e instanceof Error ? e.message : String(e)).replace(/\.?$/, ".")} Nothing was created.`;
          }
          // Later tools in this same turn (group, assignment, iPad) look the
          // child up by name inside this turn's visible set; the account was
          // just made at the caller's own school, so admit it.
          allowedScholarIds?.add(created.scholarId as Id<"users">);
          emit({
            toolComplete: {
              name: "create_scholar_account",
              result: `Created ${created.name}${created.visitor ? " (visitor)" : ""}`,
            },
          });
          return `Created scholar account "${created.name}"${
            created.username ? ` (username "${created.username}")` : " (no username)"
          }${
            created.visitor
              ? ", marked Visitor: not counted as an enrolled scholar"
              : ""
          }. ${scholarLink(created.scholarId)}\nNot yet in any group, on any assignment, or on an iPad.`;
        },
      }),
    );
  }

  // ── update_group_membership — scholar-admin, any surface ──────────────
  // The group page's add/remove member, for an agent. Same cores
  // (scholarGroups.addScholarToGroupAs / removeScholarFromGroupAs).
  // Offered in channels too, like add_assignment_scholars: a channel message
  // can steer the bot into a roster change, but only within the speaker's own
  // rights (re-checked in teacherAide.setGroupMembershipAsCaller), and the
  // change is one click to undo. It does move app grants on iPads.
  if (isScholarAdmin) {
    tools.push(
      betaTool({
        name: "update_group_membership",
        description:
          "Add a scholar to a named scholar group (e.g. 'Seals', 'Geckos') or remove them from it — the same as editing the group's members on its page. Adding grants the scholar the apps that group gets on their iPad; removing takes them away. A group is not an assignment: to put the scholar on a cohort's work, also use add_assignment_scholars. Confirm the scholar and group with the person first unless the ask names both exactly.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            groupName: {
              type: "string" as const,
              description: "The group's name, e.g. 'Seals' (case-insensitive).",
            },
            action: {
              type: "string" as const,
              enum: ["add", "remove"] as const,
              description: "add or remove",
            },
          },
          required: ["scholarName", "groupName", "action"] as const,
        },
        run: async (input) => {
          const scholar = await resolveStrict(input.scholarName);
          if (typeof scholar === "string") return scholar;
          const action = input.action === "remove" ? "remove" : "add";
          let r;
          try {
            r = await ctx.runMutation(
              internal.teacherAide.setGroupMembershipAsCaller,
              {
                callerUserId,
                groupName: input.groupName,
                scholarId: scholar.id as Id<"users">,
                action,
              },
            );
          } catch (e) {
            return `${(e instanceof Error ? e.message : String(e)).replace(/\.?$/, ".")} Nothing was changed.`;
          }
          if (!r.ok) return r.message;
          const verb = action === "add" ? "Added" : "Removed";
          const prep = action === "add" ? "to" : "from";
          emit({
            toolComplete: {
              name: "update_group_membership",
              result: `${verb} ${scholar.name} ${prep} ${r.groupName}`,
            },
          });
          if (!r.changed) {
            return action === "add"
              ? `${scholar.name} was already in ${r.groupName}; nothing changed.`
              : `${scholar.name} wasn't in ${r.groupName}; nothing changed.`;
          }
          return `${verb} ${scholar.name} ${prep} ${r.groupName}.`;
        },
      }),
    );
  }

  // ── delete_scholar — ADMIN only, PRIVATE only, IRREVERSIBLE ────────────
  if (isAdmin && isPrivate) {
    tools.push(
      betaTool({
        name: "delete_scholar",
        description:
          "PERMANENTLY delete a scholar and ALL their data — sessions, messages, observations, mastery, seeds, dossier, reports, auth accounts. THIS CANNOT BE UNDONE. Admin only. You MUST echo the resolved scholar's full name back to the teacher and get an explicit 'yes, delete <name>' before calling. Never call speculatively.",
        inputSchema: {
          type: "object" as const,
          properties: { scholarName: scholarNameProp },
          required: ["scholarName"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          try {
            const r = await ctx.runMutation(internal.teacherAide.deleteScholar, {
              callerUserId,
              scholarId: scholar.id as Id<"users">,
            });
            emit({
              toolComplete: {
                name: "delete_scholar",
                result: `Deleted ${r.name}`,
              },
            });
            return `Scholar "${r.name}" and all their data have been permanently deleted.`;
          } catch (e) {
            return e instanceof Error ? e.message : String(e);
          }
        },
      }),
    );
  }

  // ── move_scholar_to_institution — ADMIN only, PRIVATE only ────────────
  // The profile's Institution picker (institutions.setScholarInstitution),
  // e.g. a discovery-visit guest moving to the guest school afterwards. Same
  // core (institutions.moveScholarToInstitution). Admin-only because a move
  // decides which staff can see the child.
  if (isAdmin && isPrivate) {
    tools.push(
      betaTool({
        name: "move_scholar_to_institution",
        description:
          "Move a scholar's account to another school (institution) — the same as the Institution picker on their profile. Staff at the old school stop seeing them; they leave every group at the old school (the result lists which); their sessions move with them. It does NOT change assignment rosters or iPads: any assignment roster that lists them keeps them until it is edited (remove_assignment_scholars takes them off one of your own assignments, before or after the move), and an iPad stays theirs until reassign_managed_device gives it to another scholar. The school must be named exactly (its name or slug); a name that isn't exact changes nothing, and the reply lists every school's exact name to confirm with the person. Before calling, tell the person the scholar's full name and the exact destination school and get an explicit yes.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            institutionName: {
              type: "string" as const,
              description: "The destination school's name or slug, e.g. 'Friends'.",
            },
          },
          required: ["scholarName", "institutionName"] as const,
        },
        run: async (input) => {
          const scholar = await resolveStrict(input.scholarName);
          if (typeof scholar === "string") return scholar;
          let r;
          try {
            r = await ctx.runMutation(internal.institutions.moveScholarAsCaller, {
              callerUserId,
              scholarId: scholar.id as Id<"users">,
              institutionName: input.institutionName,
            });
          } catch (e) {
            return `${(e instanceof Error ? e.message : String(e)).replace(/\.?$/, ".")} Nothing was changed.`;
          }
          if (!r.ok) return r.message;
          emit({
            toolComplete: {
              name: "move_scholar_to_institution",
              result: `Moved ${scholar.name} to ${r.to}`,
            },
          });
          const left =
            r.leftGroups.length > 0
              ? ` They left these groups: ${r.leftGroups.join(", ")}.`
              : "";
          return `Moved ${scholar.name} from ${r.from ?? "no school"} to ${r.to}.${left} Assignment rosters and iPads were not changed.`;
        },
      }),
    );
  }

  // ── upload_scholar_document — teacher/admin, PRIVATE only ──────────────
  // Sensitive intake (cognitive assessments, IEPs, parent emails). Consumes
  // a file attached to this turn (in-app + button) OR a storageRef from a
  // Slack DM transcript. Kicks the extract→redact→summarize pipeline.
  // The MCP connector has neither, so it gets the upload-link form below.
  if (isTeacher && isPrivate && fileIntake === "attached") {
    tools.push(
      betaTool({
        name: "upload_scholar_document",
        description:
          "Attach an uploaded file to a scholar's sensitive document record — cognitive/neuropsych assessments, IEP/504 plans, parent emails, written observations. Uses the file the teacher attached to this message (or a storageRef if one is given). THE WRITE THAT MATTERS MOST TO CONFIRM: echo the resolved scholar's full name + the file name + the document kind and get an explicit yes BEFORE calling. Processing (extraction, redaction, teacher-facing summary) starts automatically; the dossier is NOT touched — findings reach it only through the in-app review flow.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            kind: {
              type: "string" as const,
              enum: ["assessment", "iep", "parent_email", "observation", "other"] as const,
              description: "Document kind (a cognitive assessment → \"assessment\")",
            },
            title: {
              type: "string" as const,
              description: "Human title for the document (default: the file name).",
            },
            fileName: {
              type: "string" as const,
              description: "Which attached file to use, when more than one is attached.",
            },
            storageRef: {
              type: "string" as const,
              description: "A storageRef id (e.g. from a Slack [stored file …] line), if not using an attached file.",
            },
          },
          required: ["scholarName", "kind"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          const f = resolveFile(input);
          if (!f.ok) return f.message;
          const title = (input.title ?? f.file.fileName ?? "Untitled document").trim();
          const result = await ctx.runMutation(
            internal.scholarDocuments.aideRegisterFromSlack,
            {
              callerUserId,
              scholarId: scholar.id as Id<"users">,
              storageId: f.file.storageId,
              kind: input.kind as
                | "assessment"
                | "iep"
                | "parent_email"
                | "observation"
                | "other",
              title,
              fileMimeType: f.file.mimeType,
              fileSizeBytes: f.file.sizeBytes,
            },
          );
          if (!result.ok) return result.message;
          emit({
            toolComplete: {
              name: "upload_scholar_document",
              result: `Attached "${title}" to ${scholar.name}`,
            },
          });
          return `Document "${title}" attached to ${scholar.name} (${input.kind}). Processing started — summary + key findings will appear on their Documents tab, where staff can also delete it: ${withBase(linkBase, scholarPath(scholar.id, "documents"))}`;
        },
      }),
    );

    // ── add_portfolio_item — teacher/admin, PRIVATE only ────────────────
    tools.push(
      betaTool({
        name: "add_portfolio_item",
        description:
          "Add a work-sample to a scholar's portfolio from a file the teacher attached to this message — a scanned worksheet, drawing, photo of a build, project artifact. Unlike documents, portfolio items are the kid's OWN work (no redaction). A caption + searchable text are extracted automatically.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            title: {
              type: "string" as const,
              description: "Label for the work (default: the file name).",
            },
            fileName: {
              type: "string" as const,
              description: "Which attached file to use, when more than one is attached.",
            },
            storageRef: {
              type: "string" as const,
              description: "A storageRef id, if not using an attached file.",
            },
          },
          required: ["scholarName"] as const,
        },
        run: async (input) => {
          const scholar = await resolve(input.scholarName);
          if (!scholar) return `No scholar found matching "${input.scholarName}".`;
          const f = resolveFile(input);
          if (!f.ok) return f.message;
          const title = (input.title ?? f.file.fileName ?? "Untitled work").trim();
          await ctx.runMutation(internal.teacherAide.addPortfolioItem, {
            callerUserId,
            scholarId: scholar.id as Id<"users">,
            title,
            fileStorageId: f.file.storageId,
            fileMimeType: f.file.mimeType,
            fileSizeBytes: f.file.sizeBytes,
          });
          emit({
            toolComplete: {
              name: "add_portfolio_item",
              result: `Added "${title}" to ${scholar.name}'s portfolio`,
            },
          });
          return `Work-sample "${title}" added to ${scholar.name}'s portfolio. A caption is being generated. ${scholarLink(scholar.id)}`;
        },
      }),
    );
  }

  // ── upload_scholar_document over MCP — teacher/admin, PRIVATE only ─────
  // A connector client holds the file on its own disk, and a file can't
  // travel inside a tool call, so this mints a one-time upload link
  // (convex/mcpUploads.ts) and hands back the command to send the file.
  // Only a person's own connector is "private": a service account (one
  // identity for a whole Claude Tag channel) never gets this. No storageRef
  // here: that handle only means something inside a Slack DM transcript, and
  // a connector client has no legitimate way to hold one. add_portfolio_item
  // is left out over MCP for the same reason; it can take this link flow
  // when someone needs to file work samples from a connector.
  if (isTeacher && isPrivate && fileIntake === "uploadLink") {
    tools.push(
      betaTool({
        name: "upload_scholar_document",
        description:
          "File a document from your own machine onto a scholar's sensitive document record: cognitive or neuropsych assessments, test score reports, IEP/504 plans, parent emails, written observations. A file can't travel inside this tool call, so calling it returns a one-time upload command (it works once, for 10 minutes). Run that command from your shell with the path to the file; the document is filed only when the upload finishes, and the command's reply says whether it worked. If you can't run shell commands, tell the person to attach the file in Rabbithole's Chat tab instead. PDF, JPEG, PNG, WebP and GIF only, up to 20 MB. THE WRITE THAT MATTERS MOST TO CONFIRM: echo the scholar's full name, the file name and the document kind and get an explicit yes BEFORE calling. Processing (extraction, redaction, a teacher-facing summary) starts automatically; the dossier is NOT touched, and findings reach it only through the in-app review.",
        inputSchema: {
          type: "object" as const,
          properties: {
            scholarName: scholarNameProp,
            kind: {
              type: "string" as const,
              enum: ["assessment", "iep", "parent_email", "observation", "other"] as const,
              description:
                "Document kind (a cognitive assessment or a test score report → \"assessment\")",
            },
            fileName: {
              type: "string" as const,
              description:
                "The file's name, with its extension (e.g. \"score-report.pdf\"). Sets the upload's content type and the default title.",
            },
            title: {
              type: "string" as const,
              description: "Human title for the document (default: the file name).",
            },
          },
          required: ["scholarName", "kind", "fileName"] as const,
        },
        run: async (input) => {
          // MCP passes arguments through unvalidated; a client on an old
          // cached schema may omit fileName.
          if (typeof input.fileName !== "string" || !input.fileName.trim()) {
            return "Pass fileName: the file's name with its extension, such as \"score-report.pdf\". Nothing was filed.";
          }
          // A client may pass a path; the title is just the file's name.
          const fileName = input.fileName.split(/[\\/]/).pop()?.trim() || input.fileName;
          const mimeType = mimeTypeForFileName(fileName);
          if (!mimeType) {
            return `Rabbithole can file PDF, JPEG, PNG, WebP or GIF files, and "${fileName}" isn't one of those. Nothing was filed.`;
          }
          // Strict: a partial name that fits several scholars is refused, so
          // a sensitive document can't land on the wrong child.
          const scholar = await resolveStrict(input.scholarName);
          if (typeof scholar === "string") return scholar;
          const title = (input.title ?? fileName).trim() || "Untitled document";
          const ticket = await ctx.runMutation(
            internal.mcpUploads.mintDocumentUploadTicket,
            {
              callerUserId,
              scholarId: scholar.id as Id<"users">,
              kind: input.kind,
              title,
            },
          );
          if (!ticket.ok) return ticket.message;
          const uploadUrl = withBase(
            linkBase || siteUrl(),
            `${MCP_UPLOAD_PUBLIC_PATH}${ticket.token}`,
          );
          emit({
            toolComplete: {
              name: "upload_scholar_document",
              result: `Upload link ready for ${scholar.name}`,
            },
          });
          return [
            `Upload link ready for ${scholar.name}: ${input.kind}, "${title}". It works once, for the next 10 minutes. Run this from your shell, with the file's path in place of FILE_PATH:`,
            "",
            `curl -sS -X POST --data-binary @"FILE_PATH" -H "Content-Type: ${mimeType}" ${uploadUrl}`,
            "",
            "Nothing is filed until that upload finishes. Its reply says whether it worked and links the scholar's Documents tab.",
          ].join("\n");
        },
      }),
    );
  }

  return tools;
}
