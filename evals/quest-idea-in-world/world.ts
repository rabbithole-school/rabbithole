/**
 * The production turn, rebuilt for the eval (evals/quest-idea-in-world).
 *
 * A turn here is assembled the way `/session-stream` (convex/http.ts) does it,
 * from the SHIPPED code of whichever checkout this file runs in:
 *  - the session rows are made by the real mutations (`sessions.create`) or
 *    inserted with exactly the fields the real writers set (the approved Quest:
 *    `questProposals.createMakerActivity`, `lib/independentStudy`), in an
 *    in-memory Convex (convex-test), never a deployment;
 *  - the context is the real `getSessionContext` query, the system prompt the
 *    real `buildTutorSystemPromptParts` + `layoutTutorRequest`, the history the
 *    real `assembleProjectStreamApiMessages`;
 *  - the tools are the real `makeTutorSessionTools` + `makeDesignerTools`.
 *    offer_quest_proposal, create_code and the app editor run their real code
 *    against the in-memory Convex. Every other tool is stubbed to a short "not
 *    available in this eval" result.
 *  - model, effort, max tokens, tool_choice and the refusal fallback come from
 *    lib/tutorModel's tutorRuntime, as the stream reads them.
 *
 * What is NOT reproduced (also listed in the report): render checks and the
 * build-tool truncation guard (wrappers around tool results), the app state /
 * snapshot, assets, the cache-diagnostics body field, and any prod env-gated
 * add-on (chat practice, teach-back: both default off). The scholar is a fresh
 * fictional one: no dossier, mastery, signals or earlier sessions.
 */
import Anthropic from "@anthropic-ai/sdk";
import { convexTest } from "convex-test";
import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import schema from "../../convex/schema";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { DatabaseReader } from "../../convex/_generated/server";
import {
  buildTutorSystemPromptParts,
  layoutTutorRequest,
  kickoffInstructionForContext,
  toolsForWorkshopMode,
  isTeacherBuildContext,
} from "../../convex/sessionStreamHelpers";
import {
  resolveTutorModel,
  tutorRuntime,
  supportsMidConversationSystem,
  TUTOR_REFUSAL_FALLBACK_BETA,
} from "../../convex/lib/tutorModel";
import {
  makeTutorSessionTools,
  APP_BUILD_TOOL_NAMES,
  type TutorToolSessionState,
} from "../../convex/lib/tutorSessionTools";
import { makeDesignerTools, missionToolOffer } from "../../convex/lib/designerTools";
import { buildChatInstructionSection } from "../../convex/lib/practice/chatInstruction";
import { assembleProjectStreamApiMessages } from "../../convex/lib/projectStreamMessages";
import { appBrief } from "../../convex/questProposals";
import { defaultAppDeliverable } from "../../convex/lib/appActivity";
import { QUEST_COPY } from "../../shared/questRows";

const REPO = resolve(__dirname, "../..");

/** The prod reply to QUEST_COPY.proposeOpener, scripted identically in both arms. */
export const SCRIPTED_OPENER_REPLY =
  "Hi! A Quest can be an app or game, slides, or a Python program. Tap the mic and tell me: what do you want to make, and what is it about?";

/** The tools whose real code runs; every other tool is stubbed. */
const REAL_TOOLS = new Set([
  "offer_quest_proposal",
  "create_code",
  "str_replace_based_edit_tool",
  "park_idea",
  "unpark_idea",
  "save_question",
  "set_provocation",
]);
const STUB_RESULT = "Not available in this eval; nothing happened. Carry on without it.";

/** A safety net only: prod's tool runner has no iteration cap. */
const MAX_ITERATIONS = 10;

// ── Convex in memory ───────────────────────────────────────────────────────

function convexModules(): Record<string, () => Promise<unknown>> {
  const root = join(REPO, "convex");
  const out: Record<string, () => Promise<unknown>> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "__tests__" || name === "node_modules") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|js)$/.test(name) && !name.endsWith(".d.ts")) {
        // require, not import(): the same module instances the harness's own
        // static imports load.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        out[path] = async () => require(path);
      }
    }
  };
  walk(root);
  return out;
}

let modulesCache: Record<string, () => Promise<unknown>> | null = null;

type T = ReturnType<typeof convexTest>;

export interface Profile {
  name: string;
  grade: string;
  /** The TALK level (users.readingLevel). */
  readingLevel: string;
  /** READ level and WRITE mode (lib/readingLevels.ts); unset = reader / own. */
  readLevel?: "listener" | "beginner" | "reader";
  writeMode?: "own" | "voice";
}

/** One row of a chat's history, as sendMessage and the stream write it. */
export interface HistoryRow {
  role: "user" | "assistant";
  content: string;
  inputModality?: "typed" | "spoken" | null;
}

export interface World {
  t: T;
  scholarId: Id<"users">;
  teacherId: Id<"users">;
  asScholar: ReturnType<T["withIdentity"]>;
}

/** A primary school (the default tutor profile), one fictional scholar and
 *  one fictional teacher who approves the Quest. */
export async function makeWorld(profile: Profile): Promise<World> {
  modulesCache ??= convexModules();
  const t = convexTest(schema, modulesCache);
  const ids = await t.run(async (ctx) => {
    const institutionId = await ctx.db.insert("institutions", {
      name: "Fixture School",
      slug: "fixture-school",
      kind: "school",
      isPrimary: true,
    });
    const scholarId = await ctx.db.insert("users", {
      name: profile.name,
      username: profile.name.toLowerCase().replace(/\s+/g, "-"),
      role: "scholar",
      institutionId,
      readingLevel: profile.readingLevel,
      ...(profile.readLevel ? { readLevel: profile.readLevel } : {}),
      ...(profile.writeMode ? { writeMode: profile.writeMode } : {}),
    });
    const teacherId = await ctx.db.insert("users", {
      name: "Avery Stone",
      username: "avery-stone",
      role: "teacher",
    });
    await ctx.db.insert("memberships", { userId: teacherId, role: "teacher", institutionId });
    const authSessionId = await ctx.db.insert("authSessions", {
      userId: scholarId,
      expirationTime: Date.now() + 1000 * 60 * 60 * 24,
    });
    return { scholarId, teacherId, authSessionId };
  });
  const asScholar = t.withIdentity({
    subject: `${ids.scholarId}|${ids.authSessionId}`,
    issuer: "https://convex.dev",
  });
  return { t, scholarId: ids.scholarId, teacherId: ids.teacherId, asScholar };
}

async function insertMessage(
  w: World,
  sessionId: Id<"sessions">,
  row: {
    role: "user" | "assistant";
    content: string;
    thread?: "designer" | "tutor";
    streamId?: string;
    inputModality?: "typed" | "spoken" | null;
  },
): Promise<Id<"messages">> {
  return await w.t.run(async (ctx) =>
    ctx.db.insert("messages", {
      sessionId,
      role: row.role,
      content: row.content,
      flagged: false,
      ...(row.role === "user" ? { inputModality: row.inputModality ?? ("typed" as const) } : {}),
      ...(row.thread ? { thread: row.thread } : {}),
      ...(row.streamId ? { streamId: row.streamId } : {}),
    }),
  );
}

/** Stage 1: the chat the Propose a Quest button opens (`sessions.create({})`,
 *  then QUEST_COPY.proposeOpener), with prod's reply and the scholar's line. */
export async function makeProposalChat(w: World, scholarLine: string) {
  const { id } = (await w.asScholar.mutation(api.sessions.create, {})) as {
    id: Id<"sessions">;
  };
  await insertMessage(w, id, { role: "user", content: QUEST_COPY.proposeOpener });
  await insertMessage(w, id, { role: "assistant", content: SCRIPTED_OPENER_REPLY });
  await insertMessage(w, id, { role: "user", content: scholarLine });
  return id;
}

/** An earlier chat of the scholar's, so the session under test is not their
 *  first ever (no first-session AI disclosure; SESSION CONTEXT reads them as
 *  returning, though "moments ago" rather than their real gap). */
export async function addEarlierSession(w: World) {
  await w.asScholar.mutation(api.sessions.create, {});
}

/**
 * A chat from a given history (for replaying a real conversation): "propose"
 * is the chat the Propose a Quest button opens (`sessions.create({})`),
 * "wonder" the chat the "I wonder…" box opens (`wonders.ask`, a wonder seed
 * plus its unit-less chat; the question is the history's first user row).
 * Every row is then written as the scholar's and tutor's messages.
 */
export async function makeChatWithHistory(
  w: World,
  kind: "propose" | "wonder",
  history: readonly HistoryRow[],
) {
  let id: Id<"sessions">;
  if (kind === "wonder") {
    const question = history.find((row) => row.role === "user")?.content ?? "";
    ({ sessionId: id } = (await w.asScholar.mutation(api.wonders.ask, {
      question,
      askedOn: { surface: "quests" },
    })) as { sessionId: Id<"sessions"> });
  } else {
    ({ id } = (await w.asScholar.mutation(api.sessions.create, {})) as { id: Id<"sessions"> });
  }
  for (const row of history) {
    await insertMessage(w, id, {
      role: row.role,
      content: row.content,
      ...(row.role === "user" ? { inputModality: row.inputModality ?? "typed" } : {}),
    });
  }
  return id;
}

export interface Card {
  scholar_words: string;
  mission: string;
  kind: "app" | "slides" | "python";
  title?: string;
}

/**
 * Stage 2: the approved Quest, as `questProposals.proposeQuestAs` (the unit)
 * and `answerProposalAs` → `createMakerActivity` (its one lesson and app
 * activity, brief from the real `appBrief`) leave it, then the scholar's
 * session on that activity through the real `sessions.create`.
 */
export async function makeApprovedQuest(w: World, card: Card) {
  const now = Date.now();
  const scholarWords = card.scholar_words.trim();
  const mission = card.mission.trim();
  // cleanTitle: the card's title, else the scholar's words.
  const title = (card.title?.trim() || scholarWords).slice(0, 60);
  const { activityId } = await w.t.run(async (ctx) => {
    const scholar = await ctx.db.get(w.scholarId);
    const unitId = await ctx.db.insert("units", {
      teacherId: w.scholarId,
      institutionId: scholar!.institutionId,
      title,
      emoji: "⚡",
      isActive: true,
      authorScholarId: w.scholarId,
      authorRole: "author",
      badgeOnCompletion: {
        title: `${title} — completed`,
        description: `Earned by completing every activity in "${title}".`,
        icon: "🏆",
      },
      mission: { text: mission, setAt: now },
    });
    const lessonId = await ctx.db.insert("lessons", {
      unitId,
      title,
      strand: "core",
      order: 0,
    });
    const buildContract = { invariants: [], freedoms: [], gate: mission };
    const activityId = await ctx.db.insert("activities", {
      lessonId,
      title,
      scholarDescription: mission,
      kind: "online",
      appActivity: true,
      order: 0,
      systemPrompt: appBrief(scholarWords, mission, "proposal"),
      buildContract,
      deliverable: defaultAppDeliverable({ scholarDescription: mission, buildContract }),
    });
    await ctx.db.patch(unitId, {
      questApproval: {
        state: "approved",
        kind: "app",
        scholarWords,
        proposedAt: now - 60_000,
        revision: 1,
        answeredBy: w.teacherId,
        answeredAt: now,
        advisorId: w.teacherId,
        activityId,
      },
    });
    return { activityId };
  });
  const { id } = (await w.asScholar.mutation(api.sessions.create, {
    activityId,
  })) as { id: Id<"sessions"> };
  return id;
}

// ── One turn ──────────────────────────────────────────────────────────────

export interface Usage {
  model: string;
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export interface ToolCallRecord {
  name: string;
  input: unknown;
  result: string;
  isError: boolean;
}

export interface AssistantStep {
  text: string;
  toolName: string | null;
  /** What the scholar sees of this message's text (a builder Edit turn drops
   *  text written before an app build tool: http.ts holdBuildNarration). */
  visible: boolean;
  stopReason: string | null;
}

export interface TurnResult {
  steps: AssistantStep[];
  toolCalls: ToolCallRecord[];
  visibleText: string;
  usage: Usage[];
  request: { systemChars: number; toolNames: string[]; messageCount: number };
  /** The rendered request, for inspection (written once per arm). */
  rendered?: unknown;
  model: string;
  effort: string | undefined;
  maxTokens: number;
  error?: string;
}

export async function runTurn(
  w: World,
  anthropic: Anthropic,
  sessionId: Id<"sessions">,
  opts: { kickoff: boolean; platform: "native" | "web"; keepRendered?: boolean },
): Promise<TurnResult> {
  const { t } = w;
  const builderSession = await t.run(async (ctx) => {
    const s = await ctx.db.get(sessionId);
    return s?.sessionMode ?? null;
  });
  void builderSession;

  // sendMessage / the kickoff mutation: the turn's empty assistant placeholder.
  const ctxProbe = await t.query(internal.sessionHelpers.getSessionContext, { sessionId });
  if (!ctxProbe) throw new Error("no session context");
  const thread = ctxProbe.appContext.builderPrimary ? ("designer" as const) : undefined;
  const placeholderId = await insertMessage(w, sessionId, {
    role: "assistant",
    content: "",
    streamId: `eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ...(thread ? { thread } : {}),
  });
  const session = await t.query(internal.sessionHelpers.getSessionContext, {
    sessionId,
    assistantMsgId: String(placeholderId),
  });
  if (!session) throw new Error("no session context");

  const workshopMode = "edit" as const;
  const offersProvocation = session.appContext.builderStance && opts.platform === "native";
  const offersQuestProposal =
    session.questProposalOffered && true /* supportsQuestProposalCard */ && (workshopMode as string) !== "play";
  const promptContext = {
    ...session,
    offersProvocation,
    offersQuestProposal,
    playMode: false,
    playEditAccess: "allowed" as const,
  };
  const systemParts = buildTutorSystemPromptParts(promptContext);

  const selectedTutorModel = resolveTutorModel(session.lessonActivityContext?.tutorModel);
  const runtime = tutorRuntime(selectedTutorModel, {
    appBuild: session.appContext.builderFeatures,
  });

  // History (assembleProjectStreamApiMessages), then the kickoff instruction.
  let apiMessages = await assembleProjectStreamApiMessages({
    chatHistory: session.chatHistory,
    appRequest: undefined,
    appAiTurns: session.characterContext?.turns ?? session.appJudgeContext?.turns,
    characterName: session.characterContext?.name ?? null,
    appAssetPhotos: session.appContext.builderFeatures,
    resolveImagePart: async () => null,
  });
  if (session.instructionHandback) {
    apiMessages.push({ role: "user", content: session.instructionHandback });
  }
  if (opts.kickoff) {
    apiMessages.push({ role: "user", content: kickoffInstructionForContext(session) });
  }
  const layout = layoutTutorRequest({
    stable: `${systemParts.stable}\n${buildChatInstructionSection()}`,
    dynamic: systemParts.dynamic,
    documents: systemParts.documents,
    turnSystem: systemParts.turnSystem,
    turnContext: systemParts.turnContext,
    messages: apiMessages,
    conversationBreakpointPlaced: false,
    midConversationSystem: supportsMidConversationSystem(selectedTutorModel),
  });
  apiMessages = layout.messages as typeof apiMessages;

  // ── Tools ──
  const state: TutorToolSessionState = {
    assistantMsgId: String(placeholderId),
    fullContent: "",
    lastPersistLength: 0,
    completionHadPreToolText: false,
    rubricHadPreToolText: false,
    completionPreToolClosingIsValid: false,
    rubricPreToolClosingIsValid: false,
    suppressCompletionFollowUp: false,
    activityCompletedThisStream: false,
    pendingCompletionNote: null,
    createdCodeArtifact: false,
  };
  const splitAfterTool = async (toolAction: string) => {
    const newId = await t.mutation(internal.sessionHelpers.splitStream, {
      currentMessageId: state.assistantMsgId as Id<"messages">,
      sessionId,
      contentSoFar: state.fullContent,
      toolAction,
    });
    state.assistantMsgId = String(newId);
    state.fullContent = "";
    state.lastPersistLength = 0;
  };
  const notInEval = async () => {
    throw new Error("not available in this eval");
  };
  // The ActionCtx the tool code runs against: the in-memory Convex.
  const actionCtx = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    runQuery: (ref: any, args: any) => t.query(ref, args),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    runMutation: (ref: any, args: any) => t.mutation(ref, args),
    runAction: notInEval,
    storage: { store: notInEval, get: notInEval, getUrl: notInEval, delete: notInEval },
    scheduler: { runAfter: notInEval, runAt: notInEval, cancel: notInEval },
    auth: { getUserIdentity: async () => null },
    vectorSearch: notInEval,
  };
  const hasScorableDeliverable =
    !!session.standaloneDeliverableContext &&
    session.standaloneDeliverableContext.kind !== "photo";
  const tools = await makeTutorSessionTools(actionCtx as never, () => {}, {
    session,
    projId: sessionId,
    callerUserId: w.scholarId,
    callerRole: "scholar",
    institutionId: null,
    state,
    splitAfterTool,
    hasProcess: session.processContext && session.processStateData,
    hasRubric: hasScorableDeliverable || !!session.advanceRubricContext,
    activityWasAlreadyComplete:
      !!session.standaloneDeliverableContext?.isComplete ||
      !!session.advanceRubricContext?.isComplete,
    preserveSubmittedArtifactSnapshot: false,
    hasConversationCompletion: !!session.conversationCompletionContext,
    hasActivityResources: (session.activityResourceContext?.length ?? 0) > 0,
    hasPhysicalEnv: !!session.physicalEnvironmentContext,
    isAngleKickoff:
      !!session.activityContext?.hasScholarAngles && !session.activityContext?.scholarAngleTitle,
    isOwnIsUnit: !!session.unitContext?.isOwnIsUnit,
    ownIsUnitId: (session.unitContext?.unitId ?? null) as Id<"units"> | null,
    instructionPlatform: opts.platform,
    chatPracticeOn: false,
    teachBackOn: false,
    supportsAppScripts: true,
    offersQuestProposal,
  });
  const toolsForRun = [...toolsForWorkshopMode(tools, workshopMode)];
  toolsForRun.push(
    ...(await makeDesignerTools({
      offer: missionToolOffer({
        hasMission: session.mission != null,
        workshopMode,
        teacherBuild: isTeacherBuildContext(session),
        freePlay: session.freePlay === true,
      }),
      parkIdea: (idea) =>
        t.mutation(internal.sessions.parkIdea, {
          sessionId,
          text: idea.text,
          ...(idea.reason ? { reason: idea.reason } : {}),
        }),
      unparkIdea: (text) => t.mutation(internal.sessions.unparkIdea, { sessionId, text }),
      saveQuestion: (text) =>
        t.mutation(internal.sessions.saveStarterFromSession, {
          sessionId,
          origin: "saved_question",
          text,
        }),
      ...(offersProvocation
        ? {
            setProvocation: (text: string) =>
              t.mutation(internal.sessions.setProvocation, { sessionId, text }),
          }
        : {}),
    })),
  );

  const toolCalls: ToolCallRecord[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wrapped = toolsForRun.map((tool: any) => {
    const real = REAL_TOOLS.has(tool.name);
    return {
      ...tool,
      run: async (input: unknown, context: unknown) => {
        if (!real) {
          toolCalls.push({ name: tool.name, input, result: STUB_RESULT, isError: false });
          return STUB_RESULT;
        }
        try {
          const result = await tool.run(input, context);
          toolCalls.push({
            name: tool.name,
            input,
            result: typeof result === "string" ? result : JSON.stringify(result),
            isError: false,
          });
          return result;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          toolCalls.push({ name: tool.name, input, result: message, isError: true });
          throw err;
        }
      },
    };
  });

  const usage: Usage[] = [];
  const steps: AssistantStep[] = [];
  const holdBuildNarration = session.appContext.builderStance && workshopMode === "edit";
  const result: TurnResult = {
    steps,
    toolCalls,
    visibleText: "",
    usage,
    request: {
      systemChars: layout.system.reduce((n, b) => n + b.text.length, 0),
      toolNames: wrapped.map((tool) => tool.name),
      messageCount: apiMessages.length,
    },
    model: selectedTutorModel,
    effort: runtime.effort,
    maxTokens: runtime.maxTokens,
  };
  if (opts.keepRendered) {
    result.rendered = { system: layout.system, messages: apiMessages };
  }
  try {
    const runner = anthropic.beta.messages.toolRunner(
      {
        model: selectedTutorModel,
        max_tokens: runtime.maxTokens,
        system: layout.system,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        messages: apiMessages as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        tools: wrapped as any,
        stream: true,
        tool_choice: { type: "auto", disable_parallel_tool_use: true },
        max_iterations: MAX_ITERATIONS,
        ...(runtime.effort ? { output_config: { effort: runtime.effort } } : {}),
        ...(runtime.refusalFallback ? { fallbacks: "default" } : {}),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any,
      runtime.refusalFallback
        ? { headers: { "anthropic-beta": TUTOR_REFUSAL_FALLBACK_BETA } }
        : undefined,
    );
    for await (const messageStream of runner) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const message: any = await (messageStream as any).finalMessage();
      usage.push({
        model: message.model,
        input: message.usage.input_tokens ?? 0,
        cacheWrite: message.usage.cache_creation_input_tokens ?? 0,
        cacheRead: message.usage.cache_read_input_tokens ?? 0,
        output: message.usage.output_tokens ?? 0,
      });
      const text = (message.content as Array<{ type: string; text?: string }>)
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("");
      const toolUse = (message.content as Array<{ type: string; name?: string }>).find(
        (b) => b.type === "tool_use",
      );
      const toolName = toolUse?.name ?? null;
      const visible = !(holdBuildNarration && toolName && APP_BUILD_TOOL_NAMES.has(toolName));
      steps.push({ text, toolName, visible, stopReason: message.stop_reason ?? null });
      // The stream's fullContent: released text reaches the current bubble
      // before the tool runs (the tool's split finalizes it).
      if (visible && text) state.fullContent += text;
    }
  } catch (err) {
    result.error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  }
  // finalizeStream: the last bubble keeps what was released after the last split.
  await t.run(async (ctx) => {
    const id = state.assistantMsgId as Id<"messages">;
    const row = await ctx.db.get(id);
    if (row) await ctx.db.patch(id, { content: state.fullContent, streamId: undefined });
  });
  result.visibleText = steps
    .filter((s) => s.visible && s.text.trim())
    .map((s) => s.text.trim())
    .join("\n\n");
  return result;
}

/** Scholar's next message in the builder (turn 2), as sendMessage writes it. */
export async function addScholarTurn(
  w: World,
  sessionId: Id<"sessions">,
  text: string,
  inputModality: "typed" | "spoken" = "typed",
) {
  const ctx = await w.t.query(internal.sessionHelpers.getSessionContext, { sessionId });
  const thread = ctx?.appContext.builderPrimary ? ("designer" as const) : undefined;
  await insertMessage(w, sessionId, {
    role: "user",
    content: text,
    inputModality,
    ...(thread ? { thread } : {}),
  });
}

/** The newest app's HTML in the session (what the scholar sees). */
export async function currentAppHtml(w: World, sessionId: Id<"sessions">): Promise<string | null> {
  return await w.t.run(async (ctx) => {
    // `T` erases the schema generic, so view the db through the app's typed reader.
    const rows = await (ctx.db as unknown as DatabaseReader)
      .query("artifacts")
      .withIndex("by_session", (q) => q.eq("sessionId", sessionId))
      .collect();
    const apps = rows.filter((r) => r.type === "code");
    return apps.length ? apps[apps.length - 1].content : null;
  });
}
