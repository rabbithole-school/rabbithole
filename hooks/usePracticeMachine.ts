"use client";

/**
 * The web host for the practice machine: it turns emitted commands into real
 * effects and dispatches typed results back.
 *
 * The split is the point. The reducer says WHAT should happen and rejects stale
 * results; `practiceCoordinator` decides WHETHER THIS CALLER may start a command
 * and in what order; this hook is the only place that actually calls a Convex
 * mutation or touches storage. Nothing below makes an orchestration decision —
 * if a branch here starts choosing what happens next, it belongs in the reducer.
 *
 * Two things are deliberately NOT here:
 *
 *   No one-shot latch refs. A command is emitted once by the transition that
 *   warrants it and claimed once by the coordinator, so the six latches the old
 *   orchestration needed (`breakerRepairStartedRef`, `breakerCoachStartedRef`,
 *   `breakerShownReportedRef`, `breakerFreshRequestedRef`,
 *   `breakerOutcomeReportedRef`, `doneHapticFired`) have nothing left to guard.
 *
 *   No promise chain. Ordering is a declared domain on the command, honored by
 *   the coordinator's keyed mutex, rather than a `breakerLifecycleQueueRef` that
 *   every new call site had to remember to await.
 */

import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { useConvex, useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  acquirePracticeCoordinator,
  releasePracticeCoordinator,
  type PracticeCoordinator,
} from "@/lib/practiceCoordinator";
import {
  createWebPracticeSubmitter,
  webPracticePersistenceAdapter,
} from "@/lib/practicePersistenceAdapter";
import {
  clearResumeSnapshot,
  saveResumeSnapshot,
  type ResumeSnapshot,
} from "@/shared/practiceResumeContract";
import {
  drainOutbox,
  enqueueOutboxAnswer,
  loadOutbox,
  submitWithOutboxBarrier,
  type OutboxAnswer,
} from "@/shared/practiceOutboxContract";
import { withPracticeSubmitTimeout } from "@/shared/practiceOutboxRetry";
import {
  breakerLifecycleEvent,
  retryBreakerLifecycleWrite,
  type BreakerLifecycleOperation,
} from "@/shared/practiceLifecycleRetry";
import {
  breakerLegacyOffer,
  breakerLegacyRecovery,
} from "@/shared/practiceLoop";
import {
  breakerEasyItemMatchesCommand,
  gradeResultFromSubmitResponse,
  isDurableCommand,
  persistentOpenerStopTarget,
  practiceReduce,
  type PersistentOpenerEpisode,
  type PracticeCommand,
  type PracticeEvent,
  type PracticeState,
  type SubmitAnswerResponse,
  breakerFreshItemOnScreen,
} from "@/shared/practiceMachine";

/** What the host must supply that the machine cannot know: the served-item
 *  payloads, and the surfaces a command lands on. */
export type LoadedPracticeRun = {
  itemCount: number;
  itemId: string | null;
  scopeKey: string;
  dayKey: string;
  allMapping?: boolean;
  tuneupId?: string | null;
  resume?: { idx: number; hasRecorded: boolean; itemId: string | null };
  discardResume?: boolean;
  /** `practiceSession.opener.episode`: the run is the opener's trigger item
   *  alone, and the opener owns the screen. */
  opener?: PersistentOpenerEpisode;
};

export type PracticeHostBindings = {
  scholarId: Id<"users"> | null;
  loadRun: (
    inputKey: string,
    forceFresh: boolean,
    /** The openers the scholar left on this mount: the server offers none
     *  of them again (`loadRun.declinedOpenerIds`). */
    declinedOpenerIds?: readonly string[],
  ) => Promise<LoadedPracticeRun>;
  onLoadError: (error: unknown) => void;
  /** Install a server-issued breaker item (fresh or easy) as the whole run. */
  onBreakerItem: (item: unknown, kind: "fresh" | "easy") => void;
  /** Render a served hint rung. */
  onHintRung: (
    served: unknown,
    source: "ladder" | "breaker" | "breakerRestore",
  ) => void;
  onHintError: (message: string) => void;
  onSubmitError: (message: string | null) => void;
  /** Install the server/client grade payload used only for rendering. */
  onGrade: (result: unknown, entry: OutboxAnswer) => void;
  /** Open the bounded Socratic coach on the trigger item (the persistent
   *  opener's own framing when `entry` is "persistent"). */
  onCoach: (entry?: "persistent") => void;
  onHandoff: (entryMode: "ladder" | "spiral" | "persistent") => void;
  /** The snapshot payload for a resume write; null when there is nothing to save. */
  buildResumeSnapshot: (
    resumeIdx: number,
  ) => ResumeSnapshot<unknown, unknown, unknown> | null;
  onHaptic: (style: "success" | "warning") => void;
  onQueuedCount: (count: number) => void;
  onDispatchCompleted: (receipts: unknown) => void;
  /** Rehearsal's injected client grader. Present only in rehearse mode. */
  gradeLocally?: (entry: OutboxAnswer) => Promise<unknown>;
  /** The render payload for a provisional fact verdict, installed through
   *  `onGrade` before the server's own grade replaces it. */
  provisionalGrade: (entry: OutboxAnswer, correct: boolean) => unknown;
  /** Run the Next / Try again held while that verdict was confirming. */
  onHeld: (action: "advance" | "retry") => void;
  /** That verdict's answer was lost; drop what was rendered and logged. */
  onProvisionalRetracted: (clientEventId: string) => void;
};

export type PracticeMachineHandle = {
  state: PracticeState;
  /** Dispatch an event and execute whatever it emits. */
  send: (event: PracticeEvent) => void;
  coordinator: PracticeCoordinator | null;
};

type CommandBatch = {
  sequence: number;
  commands: readonly PracticeCommand[];
};

type MachineHostState = {
  machine: PracticeState;
  batches: readonly CommandBatch[];
  nextSequence: number;
};

type MachineHostAction =
  | { type: "event"; event: PracticeEvent }
  | { type: "batchFinished"; sequence: number };

/**
 * `host` is a ref the component installs in a layout effect. The machine owns
 * state; the host owns render payloads, and those closures change every render.
 * The layout effect runs before this hook's passive command executor, so every
 * command sees the just-committed bindings without reading or writing a ref
 * during render. This is a callback handle, not a mirror of machine state.
 */
export function usePracticeMachine(
  initial: PracticeState,
  scholarId: Id<"users"> | null,
  host: { current: PracticeHostBindings },
  options: { online: boolean },
): PracticeMachineHandle {
  const convex = useConvex();
  const submit = useMutation(api.practiceSkills.submitAnswer);
  const serveHintStep = useMutation(api.practiceSkills.serveHintStep);
  const recordLifecycle = useMutation(
    api.practiceSkills.recordBreakerRecoveryLifecycle,
  );
  const recordOutcome = useMutation(api.practiceSkills.recordBreakerOutcome);
  const completeTuneup = useMutation(api.practiceTuneups.complete);

  // Commands live in reducer state, not a ref mutated from inside the reducer.
  // That keeps the reducer pure under Strict Mode while still guaranteeing a
  // command executes only after its state transition commits.
  const [hostState, rawDispatch] = useReducer(
    (current: MachineHostState, action: MachineHostAction): MachineHostState => {
      if (action.type === "batchFinished") {
        return {
          ...current,
          batches: current.batches.filter(
            (batch) => batch.sequence !== action.sequence,
          ),
        };
      }
      const step = practiceReduce(current.machine, action.event);
      if (step.state === current.machine && step.commands.length === 0) {
        return current;
      }
      if (step.commands.length === 0) {
        return { ...current, machine: step.state };
      }
      const batch: CommandBatch = {
        sequence: current.nextSequence,
        commands: step.commands,
      };
      return {
        machine: step.state,
        batches: [...current.batches, batch],
        nextSequence: current.nextSequence + 1,
      };
    },
    {
      machine: initial,
      batches: [],
      nextSequence: 1,
    },
  );

  const boundRef = host;
  const state = hostState.machine;
  // The latest committed machine state, for an executor that has awaited a
  // server call and must decide against the state as it is NOW (TRA-376).
  const machineRef = useRef(state);
  useEffect(() => {
    machineRef.current = state;
  }, [state]);
  const coordinator = useMemo(
    () => (scholarId ? acquirePracticeCoordinator(String(scholarId)) : null),
    [scholarId],
  );

  useEffect(() => {
    if (!scholarId) return;
    return () => releasePracticeCoordinator(String(scholarId));
  }, [scholarId]);

  const dispatch = useCallback((event: PracticeEvent) => {
    rawDispatch({ type: "event", event });
  }, []);

  useEffect(() => {
    if (!scholarId || state.mode !== "live") return;
    let cancelled = false;
    void loadOutbox(webPracticePersistenceAdapter, String(scholarId))
      .then((queued) => {
        if (cancelled) return;
        boundRef.current.onQueuedCount(queued.length);
        dispatch({
          type: "env:mounted",
          queuedCount: queued.length,
          online: options.online,
        });
      })
      .catch((error) => {
        console.error("practice outbox could not be read:", error);
        if (!cancelled) {
          dispatch({
            type: "persist:drainSettled",
            id: `drain:${String(scholarId)}`,
            outcome: "unreadable",
          });
        }
      });
    return () => {
      cancelled = true;
    };
    // Mount/scholar lifecycle only. Connectivity has its own typed event below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch, scholarId, state.mode]);

  useEffect(() => {
    if (!scholarId || state.mode !== "live" || !options.online) return;
    dispatch({ type: "env:online" });
  }, [dispatch, options.online, scholarId, state.mode]);

  const run = useCallback(
    async (command: PracticeCommand): Promise<void> => {
      const host = boundRef.current;
      const sid = host.scholarId;
      if (!sid) return;
      const submitOutboxEntry = createWebPracticeSubmitter(sid, submit);
      const writeBreakerLifecycle = (
        operation: BreakerLifecycleOperation,
        triggerAttemptId: string,
      ) =>
        retryBreakerLifecycleWrite({
          operation,
          write: () =>
            withPracticeSubmitTimeout(
              recordLifecycle({
                scholarId: sid,
                triggerAttemptId:
                  triggerAttemptId as Id<"practiceAttempts">,
                event: breakerLifecycleEvent(operation),
              }),
            ),
        });
      const persistBreakerLifecycle = async (
        operation: BreakerLifecycleOperation,
        id: string,
        triggerAttemptId: string,
      ) => {
        const outcome = await retryBreakerLifecycleWrite({
          operation,
          write: () =>
            withPracticeSubmitTimeout(
              recordLifecycle({
                scholarId: sid,
                triggerAttemptId:
                  triggerAttemptId as Id<"practiceAttempts">,
                event: breakerLifecycleEvent(operation),
              }),
            ),
        });
        if (outcome.status === "recorded") {
          dispatch({ type: "server:lifecycleRecorded", id });
        } else {
          console.error(
            "practice breaker lifecycle remains pending:",
            outcome.error,
          );
          dispatch({ type: "server:lifecycleFailed", id });
        }
      };

      switch (command.kind) {
        case "loadRun": {
          try {
            const loaded = await host.loadRun(
              command.inputKey,
              command.forceFresh,
              command.declinedOpenerIds ?? [],
            );
            if (loaded.opener) {
              // The opener owns the screen from its first frame: its trigger
              // item is the whole run, and no resume snapshot applies to it.
              dispatch({
                type: "run:loaded",
                id: command.id,
                itemCount: loaded.itemCount,
                itemId: loaded.itemId,
                scopeKey: loaded.scopeKey,
                dayKey: loaded.dayKey,
                // Installed by the reducer only if this load is still current.
                opener: loaded.opener,
              });
              return;
            }
            dispatch({
              type: "run:loaded",
              id: command.id,
              itemCount: loaded.itemCount,
              itemId: loaded.itemId,
              scopeKey: loaded.scopeKey,
              dayKey: loaded.dayKey,
              ...(loaded.allMapping !== undefined
                ? { allMapping: loaded.allMapping }
                : {}),
              ...(loaded.tuneupId !== undefined
                ? { tuneupId: loaded.tuneupId }
                : {}),
            });
            if (loaded.resume) {
              dispatch({
                type: "hydrate:resume",
                ...loaded.resume,
              });
            }
            if (loaded.discardResume) {
              dispatch({
                type: "persist:discardResume",
                reason: "invalid",
              });
            }
          } catch (error) {
            host.onLoadError(error);
            dispatch({ type: "run:loadFailed", id: command.id });
          }
          return;
        }

        case "submitAnswer": {
          host.onSubmitError(null);
          if (!options.online) {
            const submissionReplay =
              command.entry.submissionReplay ?? true;
            const queued = await enqueueOutboxAnswer(
              webPracticePersistenceAdapter,
              String(sid),
              { ...command.entry, submissionReplay },
            );
            if (queued) {
              host.onQueuedCount(queued.length);
              dispatch({
                type: "server:submitQueued",
                id: command.id,
                queuedCount: queued.length,
              });
            } else {
              host.onSubmitError(
                "That answer couldn’t be saved. Try again before moving on.",
              );
              dispatch({
                type: "server:submitFailed",
                id: command.id,
                submissionReplay,
              });
            }
            return;
          }
          // Always through the barrier: a live answer must never overtake an
          // older queued one, and an ambiguous failure queues under the SAME
          // receipt so the replay is a server-side no-op.
          const outcome = await submitWithOutboxBarrier({
            adapter: webPracticePersistenceAdapter,
            scholarId: String(sid),
            entry: command.entry,
            submit: submitOutboxEntry,
          });
          if (outcome.status === "submitted") {
            const res = outcome.result as SubmitAnswerResponse;
            host.onGrade(res, command.entry);
            host.onDispatchCompleted(res.dispatchCompleted);
            const initialRepair = res.breakerRecovery?.initialRepair;
            if (initialRepair?.rung) {
              host.onHintRung(initialRepair, "breaker");
            }
            dispatch({
              type: "server:submitSucceeded",
              id: command.id,
              result: gradeResultFromSubmitResponse(res, command.entry.itemId),
            });
          } else if (outcome.status === "queued") {
            host.onQueuedCount(outcome.count);
            dispatch({
              type: "server:submitQueued",
              id: command.id,
              queuedCount: outcome.count,
            });
          } else {
            // Storage itself failed: nothing was submitted and nothing durably
            // queued, so the scholar must not advance past this answer.
            host.onSubmitError(
              "That answer couldn’t be saved. Try again before moving on.",
            );
            dispatch({
              type: "server:submitFailed",
              id: command.id,
              submissionReplay: command.entry.submissionReplay ?? false,
            });
          }
          return;
        }

        case "drainOutbox": {
          const outcome = await drainOutbox({
            adapter: webPracticePersistenceAdapter,
            scholarId: String(sid),
            submit: submitOutboxEntry,
            isCancelled: () => false,
            onRemaining: host.onQueuedCount,
            onSubmitted: (res) =>
              host.onDispatchCompleted(
                (res as { dispatchCompleted?: unknown }).dispatchCompleted,
              ),
          });
          // Its own channel: a replayed historical answer is never this item's
          // grade.
          dispatch({
            type: "persist:drainSettled",
            id: command.id,
            outcome:
              outcome.status === "drained"
                ? "drained"
                : outcome.status === "unreadable"
                  ? "unreadable"
                  : "blocked",
          });
          return;
        }

        case "saveResume": {
          const snapshot = host.buildResumeSnapshot(command.resumeIdx);
          if (!snapshot) return;
          const outcome = await saveResumeSnapshot(
            webPracticePersistenceAdapter,
            String(sid),
            snapshot,
          );
          if (outcome.ok) {
            dispatch({
              type: "persist:resumeSaved",
              id: command.id,
              version: command.version,
            });
          } else {
            // Honest failure: a caller must never claim a run is resumable off
            // a write that didn't land (Safari private mode, a full quota).
            dispatch({ type: "persist:resumeFailed", id: command.id });
          }
          return;
        }

        case "clearResume": {
          await clearResumeSnapshot(webPracticePersistenceAdapter, String(sid));
          return;
        }

        case "serveHintRung": {
          try {
            const served = await withPracticeSubmitTimeout(
              serveHintStep({
                scholarId: sid,
                itemId: command.itemId,
                stepIndex: command.stepIndex,
              }),
            );
            if (!served.rung) {
              dispatch({ type: "server:hintUnavailable", id: command.id });
              return;
            }
            host.onHintRung(served, command.source);
            dispatch({
              type: "server:hintServed",
              id: command.id,
              stepIndex: served.rung.stepIndex,
              hasMore: served.hasMore,
              rungKind: served.rung.kind,
            });
          } catch {
            // Includes the "hint steps must be opened in order" guard. No rung
            // here is an ordinary breaker outcome, but a scholar-pulled ladder
            // stays retryable and names the transport failure.
            if (command.source === "ladder") {
              host.onHintError("That next step couldn’t load — try again.");
              dispatch({ type: "server:commandFailed", id: command.id });
            } else {
              dispatch({ type: "server:hintUnavailable", id: command.id });
            }
          }
          return;
        }

        case "recordBreakerLifecycle": {
          await persistBreakerLifecycle(
            command.operation,
            command.id,
            command.triggerAttemptId,
          );
          return;
        }

        case "serveBreakerFresh": {
          try {
            const request = convex.mutation(api.practiceSkills.breakerRecoverySession, {
              scholarId: sid,
              triggerAttemptId:
                command.triggerAttemptId as Id<"practiceAttempts">,
              seed: Math.floor(Math.random() * 2_000_000_000),
            });
            // An opener's request is bounded like a submit: hanging offline it must
            // surface as a failure its card can retry. The step-in is unchanged.
            const res =
              machineRef.current.breaker?.entry === "persistent"
                ? await withPracticeSubmitTimeout(request)
                : await request;
            const item = (res.items as { itemId: string }[])[0];
            if (!item) {
              dispatch({ type: "server:breakerFreshUnavailable", id: command.id });
              return;
            }
            // A re-issued serve of the item already on screen must not
            // reinstall it: that would wipe an in-flight answer (TRA-376).
            if (!breakerFreshItemOnScreen(machineRef.current, item.itemId)) {
              host.onBreakerItem(item, "fresh");
            }
            dispatch({
              type: "server:breakerFreshServed",
              id: command.id,
              itemId: item.itemId,
            });
          } catch (error) {
            console.error("practice breaker fresh item failed:", error);
            // A thrown request is not the server's "unavailable" reply: only an
            // empty `items` reply above is.
            dispatch({ type: "server:breakerFreshFailed", id: command.id });
          }
          return;
        }

        case "serveBreakerEasy": {
          try {
            const res = await convex.mutation(
              api.practiceSkills.breakerEasyFinishSession,
              {
                scholarId: sid,
                triggerAttemptId:
                  command.triggerAttemptId as Id<"practiceAttempts">,
                seed: Math.floor(Math.random() * 2_000_000_000),
              },
            );
            if (!res.available) {
              dispatch({ type: "server:breakerEasyUnavailable", id: command.id });
              return;
            }
            const item = (res.items as { itemId: string }[])[0];
            if (!item) {
              throw new Error("Easy finish response omitted its item");
            }
            if (!breakerEasyItemMatchesCommand(command, item.itemId)) {
              console.error(
                `practice breaker easy item mismatch: expected ${command.expectedItemId}, received ${item.itemId}`,
              );
              return;
            }
            host.onBreakerItem(item, "easy");
            dispatch({
              type: "server:breakerEasyServed",
              id: command.id,
              itemId: item.itemId,
            });
          } catch (error) {
            console.error("practice breaker easy finish failed:", error);
            host.onHintError("That easy finish couldn’t load — try again.");
            dispatch({ type: "server:commandFailed", id: command.id });
          }
          return;
        }

        case "launchCoach": {
          if (command.entry === "persistent") {
            // The opener's framing is honoured only once coach_escalated is
            // recorded, so the write lands BEFORE the chat opens.
            const outcome = await writeBreakerLifecycle(
              "coachEscalated",
              command.triggerAttemptId,
            );
            if (outcome.status !== "recorded") {
              console.error(
                "practice opener coach escalation remains pending:",
                outcome.error,
              );
              dispatch({ type: "server:lifecycleFailed", id: command.id });
              return;
            }
            host.onCoach("persistent");
            dispatch({ type: "server:coachOpened", id: command.id });
            dispatch({ type: "server:lifecycleRecorded", id: command.id });
            return;
          }
          host.onCoach();
          dispatch({ type: "server:coachOpened", id: command.id });
          await persistBreakerLifecycle(
            "coachEscalated",
            command.id,
            command.triggerAttemptId,
          );
          return;
        }

        case "recordBreakerOutcome": {
          try {
            await recordOutcome({
              scholarId: sid,
              itemId: command.triggerItemId,
              streak: command.missStreak,
              offer: breakerLegacyOffer(command.flow),
              recovery: breakerLegacyRecovery(command.flow),
            });
          } catch (error) {
            console.error("practice breaker outcome failed:", error);
          }
          return;
        }

        case "completeTuneup": {
          try {
            await completeTuneup({
              tuneupId: command.tuneupId as Id<"practiceTuneups">,
              correctCount: command.correctCount,
            });
          } catch (error) {
            console.error("practice tuneup completion failed:", error);
          }
          return;
        }

        case "haptic":
          host.onHaptic(command.style);
          return;

        case "openHandoff":
          host.onHandoff(command.entryMode);
          return;

        case "gradeLocally": {
          // Feed the verdict back through the SAME reducer path a live grade
          // uses (`local:graded`), so rehearse never grows a second, split
          // copy of "was this item answered" living only in the host.
          if (!host.gradeLocally) {
            dispatch({ type: "server:commandFailed", id: command.id });
            return;
          }
          const result = await host.gradeLocally(command.entry);
          const correct =
            typeof result === "object" &&
            result !== null &&
            "correct" in result &&
            (result as { correct: unknown }).correct === true;
          host.onGrade(result, command.entry);
          dispatch({ type: "local:graded", id: command.id, correct });
          return;
        }

        case "gradeProvisionally": {
          // Synchronous on purpose: the verdict is the fact's own arithmetic,
          // so it lands in the same tick the scholar pressed enter. The
          // machine then emits the real `submitAnswer`, whose result
          // re-installs the server's grade over this one.
          host.onGrade(
            host.provisionalGrade(command.entry, command.correct),
            command.entry,
          );
          dispatch({
            type: "local:provisionalGraded",
            id: command.id,
            correct: command.correct,
            entry: command.entry,
          });
          return;
        }

        case "releaseHeld":
          host.onHeld(command.action);
          return;

        case "retractProvisional":

          host.onProvisionalRetracted(command.clientEventId);

          return;

        default:
          return;
      }
    },
    [
      boundRef,
      completeTuneup,
      convex,
      dispatch,
      options.online,
      recordLifecycle,
      recordOutcome,
      serveHintStep,
      submit,
    ],
  );

  // Leaving the screen during an opener that has started records `stopped`, so
  // it does not reopen on every later load. The reducer cannot run after
  // unmount, so this one write is sent directly; nothing is sent before the
  // opener started (`persistentOpenerStopTarget`).
  // Mount-scoped: the mutation is read through a ref so a changed function
  // identity can never run this cleanup (and stop the opener) mid-session.
  const recordLifecycleRef = useRef(recordLifecycle);
  useEffect(() => {
    recordLifecycleRef.current = recordLifecycle;
  }, [recordLifecycle]);
  useEffect(
    () => () => {
      const target = persistentOpenerStopTarget(machineRef.current);
      const sid = boundRef.current.scholarId;
      if (!target || !sid) return;
      void recordLifecycleRef
        .current({
          scholarId: sid,
          triggerAttemptId: target as Id<"practiceAttempts">,
          event: "stopped",
        })
        .catch((error: unknown) => {
          console.error("practice opener stop on leave failed:", error);
        });
    },
    // `boundRef` is the host's stable ref object, so this cleanup runs only
    // on unmount.
    [boundRef],
  );

  const processingBatch = useRef<number | null>(null);
  const nextBatch = hostState.batches[0];

  // Drain one committed reducer batch at a time. `processingBatch` is an
  // imperative effect handle (not state mirroring): it closes Strict Mode's
  // setup/cleanup/setup window without participating in rendering.
  useEffect(() => {
    if (!coordinator || !nextBatch) return;
    if (processingBatch.current !== null) return;
    processingBatch.current = nextBatch.sequence;
    const runSafely = async (command: PracticeCommand) => {
      try {
        await run(command);
      } catch (error) {
        console.error(`practice command ${command.kind} failed:`, error);
        dispatch({
          type:
            command.kind === "recordBreakerLifecycle" ||
            command.kind === "launchCoach"
              ? "server:lifecycleFailed"
              : "server:commandFailed",
          id: command.id,
        });
      }
    };
    void coordinator
      .executeAll(nextBatch.commands, runSafely)
      .then(async (refused) => {
        for (const id of refused) {
          const command = nextBatch.commands.find(
            (candidate) => candidate.id === id,
          );
          if (!command) continue;
          const replayForCurrentMount =
            isDurableCommand(command) ||
            command.kind === "loadRun" ||
            command.kind === "openHandoff" ||
            command.kind === "gradeLocally" ||
            command.kind === "gradeProvisionally";
          if (!replayForCurrentMount) {
            dispatch({ type: "server:commandFailed", id });
            continue;
          }
          // A prior mount owns the first execution, but its result dispatch
          // targets that prior reducer. Wait for it, then replay this idempotent
          // command so the current mount receives its own typed result.
          do {
            await coordinator.waitForRelease(id);
          } while (!(await coordinator.execute(command, runSafely)));
        }
      })
      .catch((error) => {
        // Individual runners are caught above; this is coordinator failure.
        console.error("practice command coordinator failed:", error);
      })
      .finally(() => {
        processingBatch.current = null;
        rawDispatch({
          type: "batchFinished",
          sequence: nextBatch.sequence,
        });
      });
  }, [coordinator, dispatch, nextBatch, run]);

  return { state, send: dispatch, coordinator };
}
