/**
 * Pure helpers for the HTTP routes in `convex/http.ts` — chiefly the tutor
 * `/session-stream` route and the `/analyze` route.
 *
 * `http.ts` is a stack of long `httpAction` handlers that interleave request
 * parsing, auth, prompt building, Anthropic streaming, tool loops, and SSE
 * writing. convex-test can't drive an SSE handler end-to-end, so the testable
 * cores get lifted out here: SSE event formatting, the (error-prone) positional
 * mapping from a project context to `buildSystemPrompt`, pending-whisper
 * injection, the magic-annotation prompt, and the observer→legacy-detailed
 * mapping the `/analyze` route returns. The handlers keep only the streaming
 * plumbing.
 *
 * Runtime import edge is one-way: this module imports the value `buildSystemPrompt`
 * (and types) from `./sessionHelpers`; `sessionHelpers` never imports this.
 */
import type { SessionAppContext } from "../shared/appSurface";
import { CODE_EDITOR_TOOL_NAME } from "./lib/tutorCodeEditor";
import type { SessionMission } from "./lib/mission";
import type { PythonBenchContext } from "./lib/pythonBench";
import {
  buildSystemPromptParts,
  joinTutorPromptParts,
  type UnitContext,
  type PersonaContext,
  type PerspectiveContext,
  type ProcessContext,
  type ProcessStateData,
  type ArtifactData,
  type AppStateContext,
  type SeedData,
  type MasteryContextEntry,
  type SignalContext,
  type TimingContext,
  type LessonContext,
  type TeacherDirective,
  type GoalContext,
  type WeeklyGoalContext,
  type LessonActivityContext,
  type ActivityResourceContext,
  type PriorActivityContext,
  type GameRoundContext,
  type ActivityContext,
  type StandaloneDeliverableContext,
  type CurrentVerdictsContext,
  type AdvanceRubricContext,
  type ConversationCompletionContext,
  type WebPracticeEntry,
  type GranuleStatusEntry,
  type BaselineEvidenceEntry,
  type ActivityRecipe,
  type SeedOriginContext,
  type PracticeSkillsContext,
  type TutorRuntimeCapabilities,
} from "./sessionHelpers";
import type { DocumentNote, PhysicalEnvironmentContext } from "./prompts";
import { withConversationCacheBreakpoint } from "./lib/aideStream";
import type { Interest } from "./lib/interests";
import type { ReadLevel, WriteMode } from "./lib/readingLevels";
import {
  DEFAULT_INSTITUTION_PROMPT_PROFILE,
  type InstitutionPromptProfile,
} from "./lib/institutionPromptProfile";
import {
  normalizeAppTutorContext,
  type AppTutorRequest,
} from "../shared/appTutorRequest";

// ── Mid-stream persistence ──────────────────────────────────────────────

/** Characters of new text between mid-stream content writes. */
export const STREAM_PERSIST_INTERVAL_CHARS = 200;

/**
 * Should the stream write its text to the placeholder row now?
 *
 * Every ~200 characters, AND the moment the placeholder first has visible
 * text. The first-text write is what makes "the stored row is empty" mean
 * "the scholar has seen nothing from it". A stop or steer always STAMPS the
 * row (sessions.stampLatestStreamingAssistant; only an empty quiet app-update
 * placeholder is deleted outright); an empty stopped row is deleted later by
 * sessions.reapDeadStoppedPlaceholder, and only once its liveness heartbeat
 * is stale. Without the first-text write, a reply under 200 characters — a
 * young reader's whole turn — was never stored mid-stream, so Stop deleted
 * words already on the screen (TRA-501). `lastPersistLength` resets to 0 when
 * a tool split opens a new placeholder, so each placeholder gets its own
 * first-text write.
 */
export function shouldPersistStreamContent(
  contentLength: number,
  lastPersistLength: number,
): boolean {
  return (
    contentLength - lastPersistLength > STREAM_PERSIST_INTERVAL_CHARS ||
    (lastPersistLength === 0 && contentLength > 0)
  );
}

// ── SSE formatting ──────────────────────────────────────────────────────

/**
 * Format a payload as a Server-Sent-Events `data:` frame. Every SSE write in
 * `http.ts` goes through this, so the wire shape (`data: <json>\n\n`) is defined
 * and tested in exactly one place.
 */
export function sseEvent(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

/**
 * Convex may end an HTTP action as soon as its response stream closes. Settle
 * the lease release first so the cleanup mutation cannot be abandoned.
 */
export async function releaseLeaseBeforeClosingStream({
  release,
  close,
}: {
  release: () => Promise<void>;
  close: () => void;
}): Promise<void> {
  await release();
  close();
}

// ── Request parsing ─────────────────────────────────────────────────────

/** Pull the fields the `/session-stream` handler needs off the parsed body. */
export function parseSessionStreamBody(body: unknown): {
  sessionId: string;
  assistantMsgId: string;
  platform: "web" | "native";
  supportsRenderCheck?: true;
  /**
   * The client's app host inlines `<script src="/app-assets/…">` assets
   * (shared/appAssets.ts → inlineAppAssetScripts). Older iPad builds don't, so
   * a charm_model script would be blocked by their CSP; without this flag the
   * turn never offers charm_model.
   */
  supportsAppScripts?: true;
  /**
   * The client draws the tutor's proposal card (TRA-690, a `questProposalCard`
   * tool row and stream event) and its Propose button. Without it the turn
   * never offers offer_quest_proposal, so the tutor never points at a card the
   * screen cannot show.
   */
  supportsQuestProposalCard?: true;
  appRequest?: Pick<AppTutorRequest, "context">;
  /**
   * Present when the turn was triggered by the "Check my work" button rather
   * than a scholar message. The handler injects an ephemeral (never-persisted)
   * instruction so the tutor re-scores the rubric without a fabricated user
   * turn appearing in the transcript.
   */
  rubricCheck?: { artifactTitle?: string };
  /**
   * Present when a new activity session asks the tutor to open the conversation.
   * The instruction is model-visible only and never enters the transcript.
   */
  kickoff?: boolean;
  /**
   * The App-designer screen mode (Edit | Play). In Play the tutor talks about
   * the running app and MUST NOT rewrite it, so the server drops the code tools
   * (F9). Defaults to "edit" — the tutor keeps its full tool set everywhere
   * else, and a build kickoff is always an edit.
   *
   * This is a REQUEST, not the mode the turn runs in: `/session-stream`
   * derives the effective mode from `activities.editAccess` and the caller's
   * role (`lib/workshopPolicy.ts`, TRA-301) and clamps
   * a forged Edit to Play.
   */
  mode: "edit" | "play";
} {
  const {
    sessionId,
    assistantMsgId,
    platform,
    supportsRenderCheck,
    supportsAppScripts,
    supportsQuestProposalCard,
    appRequest,
    rubricCheck,
    kickoff,
    mode,
  } = body as {
    sessionId: string;
    streamId: string;
    assistantMsgId: string;
    platform?: unknown;
    supportsRenderCheck?: unknown;
    supportsAppScripts?: unknown;
    supportsQuestProposalCard?: unknown;
    appRequest?: { context?: unknown };
    rubricCheck?: { artifactTitle?: string };
    kickoff?: boolean;
    mode?: unknown;
  };
  const normalizedAppContext = normalizeAppTutorContext(appRequest?.context);
  const validAppRequest =
    appRequest !== null &&
    typeof appRequest === "object" &&
    !Array.isArray(appRequest);
  return {
    sessionId,
    assistantMsgId,
    platform: platform === "native" ? "native" : "web",
    supportsRenderCheck:
      supportsRenderCheck === true ? true : undefined,
    supportsAppScripts: supportsAppScripts === true ? true : undefined,
    supportsQuestProposalCard:
      supportsQuestProposalCard === true ? true : undefined,
    appRequest: validAppRequest
      ? {
          ...(normalizedAppContext ? { context: normalizedAppContext } : {}),
        }
      : undefined,
    rubricCheck:
      rubricCheck && typeof rubricCheck === "object"
        ? {
            artifactTitle:
              typeof rubricCheck.artifactTitle === "string"
                ? rubricCheck.artifactTitle
                : undefined,
          }
        : undefined,
    kickoff: kickoff === true ? true : undefined,
    mode: mode === "play" ? "play" : "edit",
  };
}

/**
 * App-designer build tools the tutor holds only in Edit; Play drops them (F9).
 * The character/judge definitions are part of the app, so they go too.
 */
export const WORKSHOP_CODE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "create_code",
  "edit_document",
  CODE_EDITOR_TOOL_NAME,
  "define_character",
  "define_judge",
]);

/**
 * The tool set for a workshop turn: in Play, the tutor watches the running app
 * and must not rewrite it, so the code tools are removed; Edit keeps them all.
 */
export function toolsForWorkshopMode<T extends { name: string }>(
  tools: readonly T[],
  mode: "edit" | "play",
): T[] {
  return mode === "play"
    ? tools.filter((tool) => !WORKSHOP_CODE_TOOL_NAMES.has(tool.name))
    : [...tools];
}

export const RENDER_CHECK_MAX_PER_TURN = 2;
export const RENDER_CHECK_POLL_INTERVAL_MS = 400;
export const RENDER_CHECK_TIMEOUT_MS = 8_000;

const BUILD_TOOL_TRUNCATION_MESSAGE =
  `Your tool call was cut off by the output limit before the code arrived. If the session already has an app, do NOT shrink it: make the change with ${CODE_EDITOR_TOOL_NAME} (str_replace or insert) in smaller pieces. Otherwise build a SMALLER first version now (a working core under roughly 300 lines), then add features with ${CODE_EDITOR_TOOL_NAME} in later calls.`;
const BUILD_TOOL_TRUNCATION_STOP_MESSAGE =
  "Do not call create_code again this turn: reply to the teacher in one short paragraph describing what you will build and ask them to say go.";

type GuardedBuildToolRunResult<T> =
  | {
      blocked: false;
      result: T;
      truncationsThisTurn: number;
    }
  | {
      blocked: true;
      result: string;
      truncationsThisTurn: number;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasNonEmptyString(
  input: Record<string, unknown>,
  key: string,
): boolean {
  const value = input[key];
  return typeof value === "string" && value.trim().length > 0;
}

function editDocumentMutationIsIncomplete(input: unknown): boolean {
  if (!isRecord(input)) return true;
  switch (input.command) {
    // Text documents are always created EMPTY (the scholar writes the words),
    // so a create carries no payload that an output-limit cut could lose.
    case "create":
      return false;
    case "rename":
      return !hasNonEmptyString(input, "title");
    case "str_replace":
      return (
        !hasNonEmptyString(input, "old_str") ||
        typeof input.new_str !== "string"
      );
    case "insert":
      return !hasNonEmptyString(input, "insert_text");
    case "view":
      return false;
    default:
      return true;
  }
}

/** The app editor's writes, cut off mid-payload (create is always refused). */
function codeEditorMutationIsIncomplete(input: unknown): boolean {
  if (!isRecord(input)) return true;
  switch (input.command) {
    case "view":
    case "create":
      return false;
    case "str_replace":
      return !hasNonEmptyString(input, "old_str");
    case "insert":
      return (
        !hasNonEmptyString(input, "insert_text") &&
        !hasNonEmptyString(input, "new_str")
      );
    default:
      return true;
  }
}

function isMutatingBuildToolCall(toolName: string, input: unknown): boolean {
  if (toolName === "create_code") return true;
  return (
    (toolName === "edit_document" || toolName === CODE_EDITOR_TOOL_NAME) &&
    (!isRecord(input) || input.command !== "view")
  );
}

/**
 * Refuse incomplete build mutations before they reach Convex. The injected
 * runner keeps this helper independent of the HTTP action and easy to test.
 */
export async function runBuildToolWithTruncationGuard<T>({
  toolName,
  input,
  stopReason,
  truncationsThisTurn,
  run,
}: {
  toolName: string;
  input: unknown;
  stopReason?: string | null;
  truncationsThisTurn: number;
  run: () => T | Promise<T>;
}): Promise<GuardedBuildToolRunResult<T>> {
  const missingPayload =
    toolName === "create_code"
      ? !isRecord(input) || !hasNonEmptyString(input, "code")
      : toolName === "edit_document"
        ? editDocumentMutationIsIncomplete(input)
        : toolName === CODE_EDITOR_TOOL_NAME
          ? codeEditorMutationIsIncomplete(input)
          : false;
  const hitOutputLimit =
    stopReason === "max_tokens" && isMutatingBuildToolCall(toolName, input);

  if (!missingPayload && !hitOutputLimit) {
    return {
      blocked: false,
      result: await run(),
      truncationsThisTurn,
    };
  }

  const nextCount = truncationsThisTurn + 1;
  return {
    blocked: true,
    result:
      nextCount >= 2
        ? `${BUILD_TOOL_TRUNCATION_MESSAGE} ${BUILD_TOOL_TRUNCATION_STOP_MESSAGE}`
        : BUILD_TOOL_TRUNCATION_MESSAGE,
    truncationsThisTurn: nextCount,
  };
}

export function canRequestRenderCheck(renderChecksThisTurn: number): boolean {
  return (
    Number.isInteger(renderChecksThisTurn) &&
    renderChecksThisTurn >= 0 &&
    renderChecksThisTurn < RENDER_CHECK_MAX_PER_TURN
  );
}

export function renderChecksEnabled({
  supportsRenderCheck,
  builderFeatures,
}: {
  supportsRenderCheck?: true;
  platform: "web" | "native";
  /** TRA-519: the session has an app (or is builder-primary). Only the builder
   *  views advertise supportsRenderCheck, so a chat view never gets one. */
  builderFeatures: boolean;
}): boolean {
  return supportsRenderCheck === true && builderFeatures;
}

/**
 * The ephemeral, non-persisted `user`-role instruction appended to the tutor's
 * message list when the scholar clicks "Check my work".
 *
 * It is model-visible only (like a teacher whisper) — never written to the DB,
 * never rendered — so no fabricated scholar turn enters the transcript. It
 * tells the tutor to re-score the rubric now (calling `update_rubric_score`)
 * and give a brief, honest Socratic reply rather than reciting the rubric.
 */
export function rubricCheckInstruction(
  artifactTitle?: string,
  opts: {
    /** The session is in the scholar's own Quest (SessionMission.ownQuest):
     *  its rubric came from the Quest bake, so the check reports where the
     *  work stands and offers a build, never a quiz (prod 2026-10-16). */
    ownQuest?: boolean;
  } = {},
): string {
  const work =
    artifactTitle && artifactTitle.trim()
      ? `their work "${artifactTitle.trim()}"`
      : "their current work";
  return (
    `[SYSTEM — this is NOT a message the scholar typed. The scholar just ` +
    `clicked the "Check my work" button to check ${work} against the ` +
    `rubric. Re-evaluate the current work against every rubric ` +
    `criterion and call update_rubric_score with a verdict for each criterion ` +
    `(pass the work's artifact_id). In chat, keep it short and warm: name ` +
    `one thing they've nailed, then ` +
    (opts.ownQuest
      ? `name the biggest remaining gap in one plain sentence and offer to ` +
        `build toward it as a yes ("Want the bots to react slower so some get ` +
        `caught?"). This is their own Quest: do NOT quiz them, ask them to run ` +
        `a test, or bring back a question they skipped; if they say no, drop ` +
        `it. Do NOT recite the rubric, list the criteria, or hand them a ` +
        `template. `
      : `ask a single Socratic question about the ` +
        `biggest remaining gap — do NOT recite the rubric, list the criteria, or ` +
        `hand them a template. `) +
    `If the work already meets every criterion, ` +
    `celebrate briefly. Before you reply, re-read every earlier ask you made in ` +
    `this conversation about the criterion you are about to probe, and what the ` +
    `scholar did with it. If they did what you asked, it is done — credit it and ` +
    `do not ask for it again in new words. If you told them to leave something as ` +
    `it is, leave it. If the gap you are about to name is something you ` +
    `earlier called enough, your reply MUST ` +
    `open with that admission in its first sentence — "I told you X was ` +
    `enough. I was too quick." — before any question. Do not present it as a ` +
    `part you cannot find: you found it, you accepted it, and you are the ` +
    `one raising the bar now. ` +
    (opts.ownQuest
      ? `If their work has not changed since your last check, say so in a few ` +
        `words and leave the gap where it is: do not offer it again or ask them ` +
        `for anything. `
      : `If their work has not changed since ` +
        `your last ask, a scholar clicking this button again is telling you your last ` +
        `ask did not land — change the move: say what you can actually see in their ` +
        `work, name the part you cannot find, and ask them to point you at it. `) +
    `If their work changed ` +
    `somewhere else, look at THAT part; do not reopen a settled one.]`
  );
}

/** The ephemeral user-role instruction for a new activity's opening turn. */
export function kickoffInstruction(): string {
  return (
    `[SYSTEM — this is NOT a message the scholar typed. The scholar just opened ` +
    `this activity and has not said anything yet. Open the conversation: greet ` +
    `the scholar briefly and warmly by name if known, then launch straight into ` +
    `the activity's opening move using the activity context already in your ` +
    `system prompt. Keep it to a few sentences and end with ONE inviting ` +
    `question that gets the scholar doing or thinking. Be Socratic: never ` +
    `lecture, list everything the activity will cover, or answer-dump. Do not ` +
    `mention that this was automatic or that the scholar did not speak.]`
  );
}

/** The ephemeral opening instruction for a teacher's app build hand-off. */
export function teacherBuildKickoffInstruction(): string {
  return (
    `[SYSTEM — not a message the teacher typed. The teacher just opened this ` +
    `build session. Build the first working version of the app described in ` +
    `your APP BUILDER MODE lead-in NOW with create_code, then describe what ` +
    `you built and the judgment calls they may want to steer. Do not greet or ` +
    `ask what to build.]`
  );
}

/** The ephemeral opening instruction for a scholar's build-first Quest step
 * (lib/mission.ts isScholarBuildKickoff): build from their own words.
 *
 * Until 2026-11-30 it also said to make "the choice that carries the concept"
 * visible and easy to change, and to ask about "the first concept decision".
 * A proposed Quest has no plan items, so on its mission line alone that
 * became a settings panel (which times tables, how hard) and a first question
 * about it; in the evals/quest-idea-in-world run it also piled pattern
 * features onto a scholar who asked for a plain timed quiz. The builder's
 * MAKE THE IDEA PART OF THE WORLD (prompts.ts) now carries the idea, and the
 * kickoff names it: run 2 of that eval showed a bare "add nothing they did
 * not ask for" also dropped the mission's idea from first builds. */
export function scholarBuildKickoffInstruction(): string {
  return (
    `[SYSTEM — not a message the scholar typed. The scholar just opened their ` +
    `own Quest, which is building the app they described: the build brief in ` +
    `your system prompt, in their words. Build the first working version NOW ` +
    `with create_code from their description, keeping their name for it and ` +
    `their idea. Build the idea their mission line names into how their world ` +
    `works, the way MAKE THE IDEA PART OF THE WORLD in your system prompt ` +
    `says, and add nothing else they did not ask for: no settings panel, no ` +
    `extra modes. Then, in two or three short sentences, say what you built ` +
    `and ask them ONE question about their world (what happens in it next, ` +
    `who is in it). No long greeting, and never ask what to build.]`
  );
}

// ── System-prompt assembly ──────────────────────────────────────────────

/**
 * The subset of `getSessionContext`'s return value that the tutor system prompt
 * is built from. Defined explicitly (rather than inferred) so a drift between
 * the query's output and the prompt builder is a type error at the call site.
 */
export type TutorPromptContext = {
  /** The TALK level (lib/readingLevels.ts). */
  readingLevel: string | null;
  /** READ level and WRITE mode (TRA-503). Optional for offline callers. */
  readLevel?: ReadLevel;
  writeMode?: WriteMode;
  /** Grapheme-inventory teams for a `beginner`'s your-turn line (TRA-504). */
  beginnerTeams?: string[];
  /** Letters/teams a linked Mentava level adds for a beginner (TRA-507). */
  beginnerExtra?: { letters: string; teams: string[] } | null;
  scholarName: string | null;
  sessionMode?: "conversation" | "workbench" | "vibecode" | null;
  /** TRA-519: how this session relates to its app (shared/appSurface.ts).
   *  Absent for offline callers, which fall back to sessionMode. */
  appContext?: SessionAppContext | null;
  /** Role "side" with an app: the work the tutor steers back to (the
   *  activity's deliverable kind; null for a discussion). */
  sideAppWork?: { deliverableKind: string | null } | null;
  /** create_code is offered (getSessionContext → lib/mission.ts
   *  mayCreateAppInSession). Absent = offered, for offline callers. */
  appCreationAllowed?: boolean;
  /** The Python bench (getSessionContext → lib/pythonBench.ts): offered,
   *  already open, which kind of chat. Absent = not offered (offline). */
  pythonBench?: PythonBenchContext | null;
  /** offer_quest_proposal is offered this turn (TRA-690): the session allows
   *  it (getSessionContext questProposalOffered), the client draws the card,
   *  and the scholar is the caller. Set by the stream; absent = not offered. */
  offersQuestProposal?: boolean;
  vibecodeStarterUsedAt?: number | null;
  /** True on a teacher test-drive session. In a vibecode session it flips the
   *  tutor into the build-partner stance (Move B). Optional so positional/
   *  offline callers default to the scholar stance. */
  isTestDrive?: boolean;
  /** The scholar's screen shows the open-exploration "Wrap up" button (see
   *  getSessionContext). Optional so guest/offline callers default to off. */
  offersWrapUp?: boolean;
  /** Rendered SCHOLAR'S PRIOR WORK IN THIS UNIT section (unit activities). */
  priorUnitWork?: string | null;
  /** The scholar's parked ideas (sessions.parkingLot), rendered where the
   *  mission tools are offered. */
  parkingLot?: ReadonlyArray<{ text: string; reason?: string }> | null;
  /** The session's MISSION (TRA-519 B1, lib/mission.ts). Optional; offline
   *  callers get no MISSION section and the authored-contract builder. */
  mission?: SessionMission | null;
  /** A free-play session (sessions.freePlay, TRA-489). Optional; offline
   *  callers default to the assignment designer. */
  freePlay?: boolean;
  /** The scholar has finished this activity (sessions.activityCompletedAt).
   *  Optional; offline callers default to an unfinished activity. */
  activityComplete?: boolean;
  /** The builder's open question (sessions.provocation). Optional; offline
   *  callers get none. */
  provocation?: string | null;
  /** set_provocation is offered this turn: a native builder turn. Offline callers default to true. */
  offersProvocation?: boolean;
  unitContext: UnitContext | null;
  personaContext: PersonaContext | null;
  perspectiveContext: PerspectiveContext | null;
  processContext: ProcessContext | null;
  processStateData: ProcessStateData | null;
  artifactData: ArtifactData[] | null;
  appStateContext: AppStateContext | null;
  dossierContent: string | null;
  dossierInterests?: Interest[];
  documentNotes: DocumentNote[] | null;
  seeds: SeedData[];
  masteryContext: MasteryContextEntry[] | null;
  signalContext: SignalContext | null;
  timingContext: TimingContext | null;
  lessonContext: LessonContext | null;
  teacherDirectives: TeacherDirective[];
  goals: GoalContext[];
  weeklyGoals: WeeklyGoalContext[];
  lessonActivityContext: LessonActivityContext | null;
  activityResourceContext?: ActivityResourceContext[] | null;
  priorActivityContext: PriorActivityContext[] | null;
  gameRoundContexts: GameRoundContext[] | null;
  activityContext: ActivityContext | null;
  standaloneDeliverableContext: StandaloneDeliverableContext | null;
  currentVerdictsContext: CurrentVerdictsContext | null;
  advanceRubricContext: AdvanceRubricContext | null;
  conversationCompletionContext: ConversationCompletionContext | null;
  practiceSkillsContext: PracticeSkillsContext | null;
  isFirstTurn: boolean;
  isFirstSession: boolean;
  lastSessionAt: number | null;
  /** THIS session's start time (the session doc's `_creationTime`). Anchors the
   *  SESSION CONTEXT gap string so the cached prompt prefix stays byte-stable
   *  across a session's turns. Optional so positional/offline callers (evals,
   *  curriculumExperiments) stay source-compatible; the live tutor path
   *  (getSessionContext) always supplies it. */
  sessionCreatedAt?: number | null;
  webPracticeContext: WebPracticeEntry[] | null;
  granuleStatusContext: GranuleStatusEntry[] | null;
  activityRecipe: ActivityRecipe | null;
  baselineEvidenceContext: BaselineEvidenceEntry[] | null;
  seedOriginContext: SeedOriginContext | null;
  physicalEnvironmentContext: PhysicalEnvironmentContext | null;
  /** Per-school identity for the tutor base + soul sections. Optional so
   *  existing callers/tests default to the byte-identical primary profile. */
  institutionProfile?: InstitutionPromptProfile;
  runtimeCapabilities?: TutorRuntimeCapabilities;
  /** App designer Play mode: the code tools are not offered this turn, so the
   *  vibecode lead-in collapses to a "switch to Edit" line and the CODE
   *  ARTIFACTS tool section is dropped (G5). Optional; defaults to Edit. Only
   *  the live tutor stream threads it. */
  playMode?: boolean;
  /** Play turns: the caller's Edit verdict (`allowed` | `locked` | `hidden`),
   *  so the Play lead-in only says "switch to Edit" when they can. Optional;
   *  defaults to allowed. Only the live tutor stream threads it. */
  playEditAccess?: "allowed" | "hidden";
};

type TeacherBuildContext = {
  isTestDrive?: boolean;
  /** getSessionContext's build-first verdict (lib/mission.ts
   *  isScholarBuildKickoff); absent for callers that never kick off. */
  scholarBuildKickoff?: boolean;
  lessonActivityContext:
    | Pick<LessonActivityContext, "starterAppId" | "appRequest">
    | null;
};

/** Whether this turn uses the teacher build-partner stance. */
export function isTeacherBuildContext(ctx: TeacherBuildContext): boolean {
  const activity = ctx.lessonActivityContext;
  return (
    ctx.isTestDrive === true &&
    (activity?.starterAppId != null || activity?.appRequest != null)
  );
}

/** Select the model-only opening instruction without changing scholar copy. */
export function kickoffInstructionForContext(
  ctx: TeacherBuildContext,
): string {
  if (isTeacherBuildContext(ctx)) return teacherBuildKickoffInstruction();
  if (ctx.scholarBuildKickoff === true) return scholarBuildKickoffInstruction();
  return kickoffInstruction();
}

/**
 * Map a project context to the tutor system prompt. Wraps `buildSystemPrompt`'s
 * long positional signature in one named place — the empty-array→null
 * conversions for seeds and directives (so their prompt sections are omitted
 * when empty) are the kind of thing that's easy to get wrong inline.
 */
export function buildTutorSystemPrompt(ctx: TutorPromptContext): string {
  return joinTutorPromptParts(buildTutorSystemPromptParts(ctx));
}

/**
 * Cache-split form of {@link buildTutorSystemPrompt}, ordered by volatility:
 * the byte-stable leading run, the turn-1-only system remainder, the session's
 * documents, the per-turn session state, and the clock and pacing. {@link layoutTutorRequest} turns these
 * into the request's system blocks and messages.
 */
export function buildTutorSystemPromptParts(ctx: TutorPromptContext): {
  stable: string;
  dynamic: string;
  documents: string;
  turnSystem: string;
  turnContext: string;
} {
  // Teacher build-partner stance (Move B) turns on ONLY for a teacher
  // test-drive of a COACHED activity — one seeded with a starter app or
  // carrying a hand-off appRequest. A teacher rehearsing a plain kids-build
  // vibecode activity (no starter, no request) keeps the scholar stance so the
  // rehearsal previews exactly what scholars will see. The request travels via
  // the dedicated, never-scholar-facing `appRequest` field, never `description`.
  const activity = ctx.lessonActivityContext;
  const teacherBuild = isTeacherBuildContext(ctx);
  return buildSystemPromptParts(
    ctx.readingLevel,
    ctx.scholarName,
    ctx.unitContext,
    ctx.personaContext,
    ctx.perspectiveContext,
    ctx.processContext,
    ctx.processStateData,
    ctx.artifactData,
    ctx.dossierContent,
    ctx.seeds.length > 0 ? ctx.seeds : null,
    ctx.masteryContext,
    ctx.signalContext,
    ctx.timingContext,
    ctx.lessonContext,
    ctx.teacherDirectives.length > 0 ? ctx.teacherDirectives : null,
    ctx.lessonActivityContext,
    ctx.priorActivityContext,
    ctx.activityContext,
    ctx.standaloneDeliverableContext,
    ctx.currentVerdictsContext,
    ctx.isFirstTurn,
    ctx.isFirstSession,
    ctx.lastSessionAt,
    ctx.webPracticeContext,
    ctx.granuleStatusContext,
    ctx.activityRecipe,
    ctx.baselineEvidenceContext,
    ctx.seedOriginContext,
    ctx.documentNotes,
    ctx.advanceRubricContext,
    ctx.practiceSkillsContext,
    ctx.physicalEnvironmentContext,
    ctx.goals.length > 0 ? ctx.goals : null,
    ctx.conversationCompletionContext,
    ctx.weeklyGoals.length > 0 ? ctx.weeklyGoals : null,
    ctx.activityResourceContext ?? null,
    ctx.gameRoundContexts,
    // Builder stance: from appContext (TRA-519); offline callers without one
    // fall back to the builder-primary session, as before the fold.
    ctx.appContext?.builderStance ?? ctx.sessionMode === "vibecode",
    ctx.sessionMode === "workbench",
    ctx.appStateContext,
    ctx.institutionProfile ?? DEFAULT_INSTITUTION_PROMPT_PROFILE,
    ctx.runtimeCapabilities,
    ctx.sessionCreatedAt ?? null,
    ctx.vibecodeStarterUsedAt ?? null,
    teacherBuild,
    teacherBuild ? (activity?.appRequest ?? null) : null,
    ctx.playMode ?? false,
    ctx.dossierInterests ?? null,
    ctx.offersWrapUp ?? false,
    ctx.priorUnitWork ?? null,
    ctx.parkingLot ?? null,
    ctx.freePlay ?? false,
    ctx.readLevel
      ? {
          read: ctx.readLevel,
          write: ctx.writeMode ?? "own",
          beginnerTeams: ctx.beginnerTeams ?? [],
          beginnerExtra: ctx.beginnerExtra ?? null,
        }
      : null,
    ctx.appContext
      ? {
          builderFeatures: ctx.appContext.builderFeatures,
          builderPrimary: ctx.appContext.builderPrimary,
          sideAppWork: ctx.sideAppWork ?? null,
          canCreateApp: ctx.appCreationAllowed !== false,
          pythonBench: ctx.pythonBench ?? null,
          questProposal: ctx.offersQuestProposal === true,
        }
      : null,
    ctx.mission ?? null,
    ctx.playEditAccess ?? "allowed",
    ctx.activityComplete ?? false,
    ctx.offersProvocation === false ? null : (ctx.provocation ?? null),
    ctx.offersProvocation !== false,
  );
}

/** A tutor system block. Assignable to both the beta tool runner's and the
 *  plain stream's `system` parameter. */
export type TutorSystemBlock = {
  type: "text";
  text: string;
  cache_control?: { type: "ephemeral" };
};

/** A mid-conversation operator message. The pinned SDK's types predate it, so
 *  the stream call site casts the laid-out messages to its param type. */
export type TutorSystemMessage = { role: "system"; content: string };

/**
 * Lay out a tutor request by volatility, so each prompt-cache entry is written
 * once and read until the thing it covers actually changes. Anthropic's cache
 * prefix is tools → system → messages, and a changed byte invalidates every
 * entry behind it, so the request runs from least to most volatile:
 *
 *   1. `stable` system block — breakpoint 1 (with the tools before it).
 *   2. `dynamic` system block — turn-1-only text, no breakpoint.
 *   3. `documents` system block — breakpoint 2. An app's line-numbered HTML is
 *      most of a late app-session prompt; a turn that doesn't edit it reads it
 *      from cache, and so can the history behind it.
 *   4. the conversation — breakpoint 3, rolling, on the last user message
 *      (withConversationCacheBreakpoint), unless the caller already placed it
 *      (an app update puts it before its never-replayed instruction).
 *   5. `turnContext` (clock, pacing) — text appended to the latest user
 *      message after breakpoint 3 (appendTurnContext).
 *   6. `turnSystem` (learning record, teacher guidance, app state, …) — a
 *      trailing `role: "system"` message after the latest user message, so it
 *      keeps operator authority and a scholar cannot imitate it. The tool
 *      runner then appends assistant(tool_use) → user(tool_result) after it,
 *      which the API accepts. When `midConversationSystem` is false (the model
 *      lacks the feature) or the messages do not end on a user turn, it joins
 *      the turn-context text instead.
 *
 * Items 5 and 6 sit after the last breakpoint: plain input, never a cache
 * write. At most three breakpoints, inside Anthropic's limit of four.
 *
 * `documentsAfterHistory` (sessions with an app): the documents move out of
 * `system` and lead the trailing system message (6), after the history. An
 * app session edits its code on most turns, and a changed documents block
 * ahead of the history made the next turn re-write the whole history to the
 * cache (the bulk of "System prompt changed" cache writes, 2026-12). After
 * the history, an edit re-writes only the code. The caller pairs this with
 * top-level automatic caching (TUTOR_TAIL_CACHE_BODY), so the tool loop's
 * later requests read the code and tail from cache. It applies only when the
 * system message can be sent; otherwise the documents stay in `system`. Empty
 * blocks are omitted (no documents → no second breakpoint). With no user
 * message to carry them, 5 and 6 end the top-level system prompt instead, after
 * the last breakpoint. Returns new arrays; the inputs are not mutated.
 */
export function layoutTutorRequest<
  M extends TurnContextMessage & { role: "user" | "assistant" },
>(args: {
  stable: string;
  dynamic: string;
  documents: string;
  turnSystem: string;
  turnContext: string;
  messages: readonly M[];
  conversationBreakpointPlaced?: boolean;
  midConversationSystem: boolean;
  documentsAfterHistory?: boolean;
}): { system: TutorSystemBlock[]; messages: Array<M | TutorSystemMessage> } {
  const system: TutorSystemBlock[] = [
    { type: "text", text: args.stable, cache_control: { type: "ephemeral" } },
  ];
  if (args.dynamic.trim()) {
    system.push({ type: "text", text: args.dynamic });
  }
  const withBreakpoint = args.conversationBreakpointPlaced
    ? [...args.messages]
    : withConversationCacheBreakpoint(args.messages);
  const hasUserMessage = withBreakpoint.some((m) => m.role === "user");
  const endsOnUser = withBreakpoint[withBreakpoint.length - 1]?.role === "user";
  const documents = args.documents.trim();
  const moveDocuments =
    args.documentsAfterHistory === true &&
    documents.length > 0 &&
    args.midConversationSystem &&
    endsOnUser;
  if (documents && !moveDocuments) {
    system.push({
      type: "text",
      text: args.documents,
      cache_control: { type: "ephemeral" },
    });
  }
  const turnSystem = [moveDocuments ? documents : "", args.turnSystem.trim()]
    .filter(Boolean)
    .join("\n\n");
  const asSystemMessage =
    turnSystem.length > 0 && args.midConversationSystem && endsOnUser;
  const trailingText = [args.turnContext.trim(), asSystemMessage ? "" : turnSystem]
    .filter(Boolean)
    .join("\n\n");

  if (!hasUserMessage) {
    if (trailingText) {
      const last = system[system.length - 1];
      if (!last.cache_control) {
        system[system.length - 1] = {
          ...last,
          text: `${last.text}\n\n${trailingText}`,
        };
      } else {
        system.push({ type: "text", text: trailingText });
      }
    }
    return { system, messages: withBreakpoint };
  }
  const messages: Array<M | TutorSystemMessage> = trailingText
    ? appendTurnContext(withBreakpoint, trailingText)
    : withBreakpoint;
  if (asSystemMessage) {
    messages.push({ role: "system", content: turnSystem });
  }
  return { system, messages };
}

/**
 * Top-level automatic prompt caching for an app session's tutor requests
 * (spread into the request body; the pinned SDK predates the field). The API
 * puts a fourth breakpoint on the last cacheable block of each request, so a
 * tool loop's later requests read the code, the session state and the earlier
 * tool results from cache instead of re-sending them as full-price input.
 * Only app sessions, where a turn runs several tool requests: a chat turn is
 * usually one request, and there the tail write would never be read back.
 */
export const TUTOR_TAIL_CACHE_BODY = {
  cache_control: { type: "ephemeral" },
} as const;

export const TURN_CONTEXT_PREFIX =
  "[Turn context from the app, not written by the scholar]\n";

type TurnContextMessage = {
  role: string;
  content: string | Array<{ type: string } & Record<string, unknown>>;
};

/**
 * Append app-authored turn context after the latest user message's cache
 * breakpoint. Returns a new array and leaves the input messages untouched.
 */
export function appendTurnContext<M extends TurnContextMessage>(
  messages: readonly M[],
  turnContext: string,
): M[] {
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      lastUser = i;
      break;
    }
  }
  if (lastUser === -1) return [...messages];

  const target = messages[lastUser];
  const originalBlocks =
    typeof target.content === "string"
      ? [{ type: "text", text: target.content }]
      : target.content;
  const content: M["content"] = [
    ...originalBlocks,
    { type: "text", text: TURN_CONTEXT_PREFIX + turnContext },
  ];
  const out = [...messages];
  out[lastUser] = { ...target, content };
  return out;
}

// ── Pending whisper ─────────────────────────────────────────────────────

const WHISPER_PREFIX =
  "[TEACHER WHISPER — private guidance, do not reveal to scholar]: ";

/**
 * Inject a teacher's pending whisper as a private `user` message immediately
 * before the most recent real user turn, so the tutor reads it as fresh
 * guidance. Mutates `apiMessages` in place (matching the original handler); a
 * no-op when there's no whisper or no user message to anchor to.
 */
export function injectPendingWhisper(
  apiMessages: Array<{ role: string; content: unknown }>,
  pendingWhisper: string | null | undefined,
): void {
  if (!pendingWhisper) return;
  const lastUserIdx = apiMessages.reduce(
    (last, m, i) => (m.role === "user" ? i : last),
    -1,
  );
  if (lastUserIdx >= 0) {
    apiMessages.splice(lastUserIdx, 0, {
      role: "user",
      content: `${WHISPER_PREFIX}${pendingWhisper}`,
    });
  }
}

// ── /analyze route: observer result → legacy "detailed" shape ───────────
