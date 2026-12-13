/**
 * Workshop mode (Edit | Play) — the single screen-mode axis for the App
 * designer surface (review/teacher-build-flow.html §2/§4). Framework-free so
 * the web Workshop and its unit tests share one source of truth; the native
 * twin (PR 3) reuses the same derivation.
 *
 * Edit talks to the designer and versions the app; Play runs the app and talks
 * to the tutor. The mode is URL-persisted (a `?mode=` search param) so a reload
 * keeps the teacher/scholar where they were.
 */

export type WorkshopMode = "edit" | "play";

/** The search param that persists the mode across a reload. */
export const WORKSHOP_MODE_PARAM = "mode";

/**
 * Per-activity edit policy (`activities.editAccess`), the teacher's choice:
 * "always" (and absent) lets scholars build in Edit; "never" hides the Edit
 * segment entirely (Play is the only mode).
 */
export type EditAccess = "always" | "never";

/**
 * Every value `activities.editAccess` can hold. "afterCompletion" (play first,
 * Edit unlocks once the scholar finishes) is LEGACY: retired 2026-11-23,
 * because finishing changes no rules. No writer offers it; old rows keep it.
 * Read a stored value only through `editAccessOf`.
 */
export type StoredEditAccess = EditAccess | "afterCompletion";

/**
 * The one read of a stored edit policy. A legacy "afterCompletion" reads as
 * "always": the scholar can build whether or not they have sent their app.
 */
export function editAccessOf(
  stored: StoredEditAccess | null | undefined,
): EditAccess {
  return stored === "never" ? "never" : "always";
}

/**
 * The SERVER's verdict on Edit for the current viewer of one session
 * (`sessions.getWithMessages` → `effectiveEditAccess`), derived from the
 * activity's `editAccess` and the caller's role:
 *  - `allowed`: both segments live;
 *  - `hidden`: no Edit | Play control at all — Play is the only state.
 * Clients render this; they never re-derive the policy.
 */
export type EffectiveEditAccess = "allowed" | "hidden";

/** Which chat thread a mode talks to: Edit → the designer, Play → the tutor. */
export type WorkshopThread = "designer" | "tutor";

export function threadForMode(mode: WorkshopMode): WorkshopThread {
  return mode === "play" ? "tutor" : "designer";
}

/**
 * The thread a stored message belongs to. `thread` is stamped server-side per
 * turn; a message without one predates the field, and every such vibecode turn
 * was a designer turn (there was no Play then), so absent reads as "designer".
 */
export function messageThread(message: {
  thread?: WorkshopThread | null;
}): WorkshopThread {
  return message.thread ?? "designer";
}

/**
 * Whether a stored turn should show in the chat for the given screen mode. A
 * turn is hidden ONLY when it is EXPLICITLY stamped with the other thread
 * (designer turns never show in Play; tutor turns never show in Edit). An
 * unstamped legacy turn (pre-`thread`) stays visible in BOTH modes — this is
 * deliberately more permissive than `messageThread`'s designer default: if a
 * teacher flips a live activity to `never` after PR 4, pinning the scholar to
 * Play, that scholar's earlier unstamped turns must NOT vanish from their view
 * (native never filtered them out; this keeps web consistent).
 */
export function messageVisibleInMode(
  message: { thread?: WorkshopThread | null },
  mode: WorkshopMode,
): boolean {
  const stamped = message.thread ?? null;
  return stamped === null || stamped === threadForMode(mode);
}

/**
 * The mode a turn actually runs in: the client's `mode` is a REQUEST, clamped
 * by the server's verdict. Only `allowed` honors an Edit request; a hidden
 * Edit runs the turn as Play (tutor thread, no code tools, no version).
 */
export function effectiveWorkshopMode(
  requested: WorkshopMode,
  access: EffectiveEditAccess,
): WorkshopMode {
  return requested === "edit" && access === "allowed" ? "edit" : "play";
}

export type WorkshopModeSession = {
  /** A teacher build hand-off (`getWithMessages` → `teacherBuildKickoff`). */
  teacherBuildKickoff?: boolean;
  /** The session's activity carries an `appRequest` (a coached app). */
  hasAppRequest?: boolean;
  /**
   * The SERVER's opening mode for this caller (`getWithMessages` →
   * `defaultWorkshopMode`, `workshopOpeningFor` in convex/lib/workshopPolicy).
   * A server "play" wins: a teacher rehearsing an app scholars only play opens
   * where the scholar does (TRA-477).
   */
  serverDefault?: WorkshopMode | null;
  /**
   * The session was seeded from the activity's starter app
   * (`sessions.vibecodeStarterUsedAt`), an app the scholar did not build.
   * `false`: no app was handed to them, so the app gets built here. Set when
   * the session is made and never changes, so the mode does not flip once
   * the first build lands. Absent = unknown, which keeps the coached default.
   */
  openedOnStarter?: boolean;
  /** An app with a character is on screen (only the scholar-facing artifact
   *  read carries it): the scholar plays it with the tutor. */
  hasAppCharacter?: boolean;
};

/**
 * The default mode for a fresh session, before any `?mode=` override:
 *  - the server said Play (`serverDefault`) → Play;
 *  - a teacher build session (`teacherBuildKickoff`) opens in Edit — the build
 *    is already running and the teacher is shaping the app;
 *  - an app with a character opens in Play — in Edit the tutor hears none of
 *    the exchanges;
 *  - a scholar coached session (an `appRequest` app they did not build) opens
 *    in Play — they use the app with the tutor — but only when it was handed
 *    one: a session that did not open on the starter has nothing to play
 *    yet, and opens in Edit, where its app gets built (a scholar who may not
 *    edit is clamped back to Play by the caller, and the Play tutor says how
 *    to get an app). A Gecko opened four app activities in Play with nothing
 *    in them (prod, Nov 2026);
 *  - a scholar vibecode / blank session opens in Edit — building is the point.
 */
export function defaultWorkshopMode(session: WorkshopModeSession): WorkshopMode {
  if (session.serverDefault === "play") return "play";
  if (session.teacherBuildKickoff) return "edit";
  if (session.hasAppCharacter) return "play";
  if (session.hasAppRequest && session.openedOnStarter !== false) return "play";
  return "edit";
}

/**
 * Whether the tutor chat opens beside the app by default (Andy, 2026-10-12).
 * The chat pane is otherwise a toggle that starts closed (F14b); the one
 * exception is a scholar PLAYING their own session of a Play-only app that has
 * a character (the witness lesson: the character plays, the tutor teaches), so
 * the tutor's questions are on screen instead of behind the Chat button.
 *
 * Play-only is the server's `hidden` verdict (`editAccess: "never"`); staff
 * always get `allowed`, so a teacher's rehearsal never qualifies, and a Build
 * (`always`) app keeps the closed default.
 * Callers apply this once, as the initial value, and only where the chat is a
 * side column: a narrow screen's bottom drawer would cover the app.
 *
 * A tile session (`getWithMessages` → `tileSession`) never opens it, even for
 * an app with a character: a tile is somewhere the scholar goes to make
 * something, and the tutor appears when asked.
 */
export function defaultChatOpen({
  access,
  hasAppCharacter,
  isSessionOwner,
  isTestDrive,
  tileSession = false,
}: {
  access: EffectiveEditAccess;
  hasAppCharacter: boolean;
  isSessionOwner: boolean;
  isTestDrive: boolean;
  tileSession?: boolean;
}): boolean {
  return (
    access === "hidden" &&
    hasAppCharacter &&
    isSessionOwner &&
    !isTestDrive &&
    !tileSession
  );
}

/**
 * Project the server's verdict onto the two rendering booleans the Workshop
 * uses: whether the Edit | Play control renders at all, and whether the Edit
 * segment is live.
 */
export function editControlFor(access: EffectiveEditAccess): {
  showControl: boolean;
  editUnlocked: boolean;
} {
  return {
    showControl: access !== "hidden",
    editUnlocked: access === "allowed",
  };
}

/**
 * Resolve the live mode from the URL param and the derived default, clamped by
 * whether Edit is available. An `edit` request with Edit unavailable falls back
 * to Play — the honest state when the segment is absent.
 */
export function resolveWorkshopMode({
  param,
  fallback,
  editSelectable = true,
}: {
  param: string | null | undefined;
  fallback: WorkshopMode;
  editSelectable?: boolean;
}): WorkshopMode {
  const requested: WorkshopMode =
    param === "edit" || param === "play" ? param : fallback;
  if (requested === "edit" && !editSelectable) return "play";
  return requested;
}

/**
 * Switching to Play makes the code viewer read-only (no `onSave`), so a pending
 * Edit draft must first be persisted through the still-live Edit save. Flush,
 * and only enter Play when it succeeds. If the flush rejects — typically an
 * unresolved "changed somewhere else" conflict or a network failure — STAY in
 * Edit and surface the error: flipping to Play would let the read-only viewer
 * silently drop the teacher's unsaved edit. Framework-free so the branch is
 * unit-testable without the client-only Workshop.
 */
export async function switchToPlayMode({
  flush,
  setPlay,
  onFlushError,
}: {
  /** Persist any pending Edit draft (`flushAllArtifactSaves`). */
  flush: () => Promise<void>;
  /** Commit the mode to Play — called ONLY after a successful flush. */
  setPlay: () => void;
  /** Surface a failed flush; the mode is left in Edit. */
  onFlushError: (error: unknown) => void;
}): Promise<void> {
  try {
    await flush();
  } catch (error) {
    onFlushError(error);
    return;
  }
  setPlay();
}

/**
 * The saved-at readout in the Edit bar. `null` before the first autosave reads
 * "not saved yet"; a save under a minute old reads "Saved just now"; older
 * saves read "Saved 2:14 pm" (lowercase meridiem, no leading zero on the hour).
 * Formatted by hand so the output is deterministic across locales/timezones —
 * `now` and `savedAt` are already local wall-clock milliseconds.
 */
export function formatSavedAt(
  savedAt: number | null | undefined,
  now: number,
): string {
  if (savedAt == null) return "not saved yet";
  if (now - savedAt < 60_000) return "Saved just now";
  return `Saved ${formatClockTime(savedAt)}`;
}

/**
 * The App designer's one clock: `h:mm am/pm` from local wall-clock
 * milliseconds, no leading zero on the hour, lowercase meridiem. The saved-at
 * readout and every History row (web panel, native sheet) print this same
 * string, so a revision's time and the bar's time can never disagree by
 * format. Hand-formatted so it is deterministic across locales and runtimes.
 */
export function formatClockTime(ms: number): string {
  const date = new Date(ms);
  let hours = date.getHours();
  const minutes = date.getMinutes();
  const meridiem = hours >= 12 ? "pm" : "am";
  hours = hours % 12;
  if (hours === 0) hours = 12;
  const mm = minutes < 10 ? `0${minutes}` : String(minutes);
  return `${hours}:${mm} ${meridiem}`;
}

/**
 * What a viewer's Play surface carries beyond the app itself (TRA-477). A
 * scholar who only PLAYS an app (Edit hidden: a Play-only or starter
 * app) gets the app and nothing else: no "Reset app state" (it wipes their
 * saved progress in an app they cannot rebuild) and no viewer chrome (the lone
 * Preview pill and the language label are builder furniture). Staff keep both,
 * since a teacher rehearsing wants a clean slate on demand, and so does a
 * scholar with Edit live, since the app is their own build.
 *
 * Reset also needs the session's owner: `appStates.clearSessionState` is
 * owner-gated, so anyone else would only see an error toast (TRA-317).
 */
export function playSurfaceFor({
  mode,
  access,
  isStaff,
  isSessionOwner,
}: {
  mode: WorkshopMode;
  access: EffectiveEditAccess;
  isStaff: boolean;
  isSessionOwner: boolean;
}): { showResetAppState: boolean; showViewerChrome: boolean } {
  return {
    showResetAppState:
      mode === "play" && canResetAppState({ access, isStaff, isSessionOwner }),
    showViewerChrome: mode === "edit" || isStaff || access === "allowed",
  };
}

/**
 * Who may reset an app's saved state, whatever the mode: its owner, when they
 * build it (staff, or a scholar with Edit live). The rules of playSurfaceFor
 * above minus its Play-only check. The native builder calls this directly: its
 * Allow edits switch only decides what the next chat message may do, so Reset
 * belongs to the app on screen and shows with the switch on or off.
 */
export function canResetAppState({
  access,
  isStaff,
  isSessionOwner,
}: {
  access: EffectiveEditAccess;
  isStaff: boolean;
  isSessionOwner: boolean;
}): boolean {
  return isSessionOwner && (isStaff || access === "allowed");
}

/**
 * An app scholars only play: the activity has a starter app and its edit
 * policy is "never". Rehearsal copy for such an activity talks about playing
 * the app, never about building one.
 */
export function isPlayOnlyApp(activity: {
  editAccess?: StoredEditAccess | null;
  hasStarter: boolean;
}): boolean {
  return activity.hasStarter && editAccessOf(activity.editAccess) === "never";
}
