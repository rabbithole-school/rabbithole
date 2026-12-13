// Staff-aide transport for a teacher's Quest offer (TRA-696,
// convex/questProposals.ts): the bot offers one named scholar a Quest that
// arrives already approved, with the asking teacher as its advisor.
//
// A Quest is ONE thing the scholar makes: an app, a presentation or a Python
// program (review/quests-rebuilt-proposal.html, "One activity per Quest"). So
// the offer carries only what it is, its name and its one-line mission, and
// the Quest's one activity is made when the scholar starts it. This replaced
// the older pair create_scholar_quest + offer_scholar_quest, which built a
// multi-lesson unit and pointed a teacher seed at it: that never shows on the
// Quests tab the rebuild made, and the Sky no longer holds invitations.
//
// Teacher roles only. The scholar is resolved strictly inside the caller's
// scholar lens, so a loose name never lands a Quest on the wrong child, and
// the offer core re-checks who may offer (mayActOnScholarQuest).

import { ConvexError } from "convex/values";
import type { ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { AideEmit } from "./aideStream";
import {
  QUEST_PROPOSAL_KIND_LINE,
  type QuestProposalKind,
} from "./questApproval";
import { QUEST_PROPOSAL_TITLE_MAX, type QuestOfferState } from "../questProposals";
import { QUEST_MISSION_LIMITS } from "../units";
import { isTeacherRole, type Role } from "./roles";
import { resolveScholarByNameStrict } from "./scholarReadTools";

export const QUEST_OFFER_TOOL_NAME = "offer_scholar_quest" as const;

const QUEST_KINDS = ["app", "slides", "python"] as const satisfies readonly QuestProposalKind[];

export const QUEST_OFFER_TOOL_DESCRIPTION =
  "Offer one scholar a Quest. A Quest is ONE thing the scholar makes, of one of three kinds: an app (they direct the app builder), a presentation, or a Python program (they write it in the Python bench). There are no lessons or steps to build: the offer is the whole Quest, and its one activity is made when the scholar starts it. " +
  "The offer arrives already approved, and you, the teacher asking, become its advisor. The scholar sees it on their Quests tab, marked as picked for them by you, with a Start building button, and can start it or set it aside. It also opens a conversation with them in Messages, starting with your line and the mission. When they say it is ready to show, award_quest_badge gives it its badge. Nothing goes on their Sky when you offer it: the Sky holds no invitations, only things the scholar did (their wonders, and Quests they have worked on or shown). " +
  "Use it only when the teacher asks for a Quest for one named scholar, or agrees when you suggest one. Other work for one scholar is not a Quest: a tutor session for them is give with newActivity, and a set of lessons for them is create_unit, then give with scholarNames (giving publishes the unit, so other scholars can start it too: name it for what it teaches, never after the scholar). Anything for a class or group starts with create_unit. A game or app made for the scholar to play is not a Quest either. " +
  "The title and the mission are shown to the scholar, so confirm the kind, title and mission with the teacher before calling. Offering the same title to the same scholar again returns the first offer, says where it stands, and sends nothing new; to offer a different Quest, give it a different title.";

/** What the bot can say about an earlier offer it found, plainly. */
function earlierOfferLine(
  state: QuestOfferState,
  scholarName: string,
  title: string,
): string {
  switch (state) {
    case "waiting":
      return `${scholarName} was already offered "${title}", and it is still waiting on their Quests tab. Nothing new was sent.`;
    case "set_aside":
      // A scholar's "Not now" and a teacher's retract look the same here.
      return `${scholarName} was offered "${title}" before, and it is off their Quests tab now: they set it aside, or a teacher retracted it. Nothing new was sent. If the teacher wants it back on their Quests tab, reopen_scholar_quest with this unitId puts it there.`;
    case "started":
    case "unlocked_started":
      return `${scholarName} already started the Quest "${title}". Nothing new was sent.`;
    case "other":
      return `${scholarName} was offered "${title}" before. Nothing new was sent.`;
  }
}

/** The refusal as one sentence, so the line after it reads as its own. */
function errorText(e: unknown): string {
  const text = (
    e instanceof ConvexError
      ? String(e.data)
      : e instanceof Error
        ? e.message
        : String(e)
  ).trim();
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

export async function makeQuestOfferTools(
  ctx: ActionCtx,
  emit: AideEmit,
  opts: {
    role: Role | null | undefined;
    callerUserId: Id<"users">;
    allowedScholarIds?: Set<Id<"users">>;
  },
) {
  if (!isTeacherRole(opts.role)) return [];
  const { callerUserId, allowedScholarIds } = opts;
  const { betaTool } = await import(
    "@anthropic-ai/sdk/helpers/beta/json-schema"
  );

  function done(result: string): string {
    emit({ toolComplete: { name: QUEST_OFFER_TOOL_NAME, result } });
    return result;
  }

  const offerTool = betaTool({
    name: QUEST_OFFER_TOOL_NAME,
    description: QUEST_OFFER_TOOL_DESCRIPTION,
    inputSchema: {
      type: "object" as const,
      properties: {
        scholarName: {
          type: "string" as const,
          description:
            "The scholar's name. It must match exactly one scholar: an ambiguous name offers nothing and lists the candidates.",
        },
        kind: {
          type: "string" as const,
          enum: [...QUEST_KINDS],
          description:
            "What the scholar will make: app (an app or game they direct the app builder to make), slides (a presentation), or python (a Python program they write in the Python bench).",
        },
        title: {
          type: "string" as const,
          description: `The Quest's name, as the scholar sees it on their Quests tab (${QUEST_PROPOSAL_TITLE_MAX} characters or fewer), e.g. "Tide Pool Guide".`,
        },
        mission: {
          type: "string" as const,
          description: `One line written to the scholar: what they will make and who it is for (${QUEST_MISSION_LIMITS.maxText} characters or fewer), e.g. "Make a guide that helps a first grader find three tide pool animals". It shows under the Quest's name and opens its conversation.`,
        },
      },
      required: ["scholarName", "kind", "title", "mission"] as const,
    },
    run: async (input: {
      scholarName: string;
      kind: QuestProposalKind;
      title: string;
      mission: string;
    }) => {
      const match = await resolveScholarByNameStrict(
        ctx,
        input.scholarName,
        allowedScholarIds,
      );
      if (match.kind === "ambiguous") {
        return done(
          `Ambiguous scholar "${input.scholarName}" matches ${match.candidates.map((c) => c.name).join(", ")}. Use the exact name; nothing was offered.`,
        );
      }
      if (match.kind === "none") {
        return done(`No scholar matched "${input.scholarName}". Nothing was offered.`);
      }
      const scholarId = match.scholar.id as Id<"users">;
      const scholarName = match.scholar.name;

      let outcome: {
        unitId: Id<"units">;
        created: boolean;
        title: string;
        mission: string;
        kind: QuestProposalKind;
        state: QuestOfferState;
      };
      try {
        outcome = await ctx.runMutation(
          internal.questProposals.offerAideQuestForUser,
          {
            offererId: callerUserId,
            scholarId,
            kind: input.kind,
            title: input.title,
            mission: input.mission,
          },
        );
      } catch (e) {
        return done(`Could not offer the Quest: ${errorText(e)} Nothing was offered.`);
      }

      const kindLine = QUEST_PROPOSAL_KIND_LINE[outcome.kind];
      const result = outcome.created
        ? `Offered ${scholarName} the Quest "${outcome.title}" (${kindLine.toLowerCase()}). It is on their Quests tab, marked as picked for them by you, with a Start building button; they can start it or set it aside. Starting it makes the Quest's one activity, and you are its advisor. Its conversation with them is in Messages.`
        : earlierOfferLine(outcome.state, scholarName, outcome.title);
      emit({
        toolComplete: {
          name: QUEST_OFFER_TOOL_NAME,
          result: outcome.created
            ? `Offered ${outcome.title} to ${scholarName}`
            : `${scholarName} already had ${outcome.title}`,
        },
      });
      return JSON.stringify({
        scholar: scholarName,
        created: outcome.created,
        unitId: outcome.unitId,
        title: outcome.title,
        kind: kindLine,
        mission: outcome.mission,
        state: outcome.state,
        result,
      });
    },
  });

  return [offerTool];
}
