import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ─────────────────────────────────────────────────────────────────────────
// The native mirror of components/practice/__tests__/practiceMachineOwnership
// .test.ts — a literal source-shape regression enforcing that
// `usePracticeMachine` plus its coordinator remain the SOLE canonical owner
// of run idx/item phase/hasRecorded/missCount/hint progression/breaker
// state/lane suspension/persistence/terminal/tune-up completion in
// native/src/app/practice.tsx. It is deliberately a string/regex check on the
// FILE, not a rendered-component test: this screen has no existing render
// harness (mounting it needs ~20 mocked Convex queries), and the property
// being enforced — "the deleted orchestration never comes back" — is a
// property of the SOURCE, not of any one behavior a render would exercise.
// ─────────────────────────────────────────────────────────────────────────

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const source = readFileSync(resolve(repoRoot, "native/src/app/practice.tsx"), "utf8");
const executorSource = readFileSync(
  resolve(repoRoot, "native/src/hooks/usePracticeMachine.ts"),
  "utf8",
);
const manipulativeSource = readFileSync(
  resolve(repoRoot, "native/src/components/manipulatives/NativeManipulativeItem.tsx"),
  "utf8",
);
const breakerHydrationSource = readFileSync(
  resolve(repoRoot, "native/src/lib/breakerHydration.ts"),
  "utf8",
);

describe("native practice.tsx machine ownership", () => {
  // A breaker episode is scholar-WIDE but must only own the run it belongs to.
  // The screen is keyed without the domain, so a switch re-renders in place:
  // the host has to hand the reducer an explicit clear BEFORE asking for the
  // new run, or the stale breaker state refuses every load. Order matters, so
  // pin it in the source — there is no render harness for this screen.
  it("clears a non-applicable breaker before asking for a run", () => {
    expect(source).toContain('type: "hydrate:noBreakerForRun"');
    const clear = source.indexOf('type: "hydrate:noBreakerForRun"');
    const load = source.indexOf('type: "run:inputsChanged"', clear);
    expect(clear).toBeGreaterThanOrEqual(0);
    expect(load).toBeGreaterThan(clear);
    // And the decision itself comes from the ONE shared predicate, never a
    // domain comparison re-derived locally.
    expect(source).toContain("breakerEpisodeAppliesToRun({");
  });

  it("uses the shared machine as its orchestration boundary", () => {
    expect(source).toContain("usePracticeMachine(");
    expect(source).toContain('type: "run:inputsChanged"');
    expect(breakerHydrationSource).toContain('type: "hydrate:breaker"');
    expect(source).toContain('type: "ui:submit"');
    expect(source).toContain('type: "lane:mappingAnswered"');
    expect(source).toContain('type: "lane:mappingRetry"');
    expect(source).toContain('type: "lane:batchAppended"');
    expect(source).toContain('type: "lane:handoffClosed"');
    expect(source).toContain('type: "lane:coachEnded"');
    expect(source).toContain('type: "lane:tailAccepted"');
    expect(source).toContain('type: "lane:beatProceeded"');
    expect(source).toContain('type: "lane:entered"');
    expect(source).toContain('type: "ui:retry"');
    expect(source).toContain('type: "ui:breakerRepairStarted"');
    expect(source).toContain('type: "ui:breakerEasyFinish"');
    expect(source).toContain('type: "ui:breakerCoach"');
    expect(source).toContain('type: "ui:breakerClose"');
    expect(source).toContain("useLayoutEffect(");
    // The executor (native's usePracticeMachine.ts) is the ONLY place that
    // calls the durable mutations directly, or touches the outbox/resume
    // storage contracts — never the component.
    expect(executorSource).toContain('type: "run:loaded"');
    expect(executorSource).toContain('type: "hydrate:resume"');
    expect(executorSource).toContain("enqueueOutboxAnswer(");
    expect(executorSource).toContain("submitWithOutboxBarrier(");
    expect(executorSource).toContain("withPracticeSubmitTimeout(");
    expect(source).not.toContain("useMutation(api.practiceSkills.submitAnswer)");
    expect(source).not.toContain("useMutation(api.practiceSkills.serveHintStep)");
    expect(source).not.toContain("useMutation(api.practiceSkills.recordBreakerRecoveryLifecycle)");
    expect(source).not.toContain("useMutation(api.practiceSkills.recordBreakerOutcome)");
    expect(source).not.toContain("useMutation(api.practiceTuneups.complete)");
  });

  it("does not restore the deleted native orchestration cluster", () => {
    for (const identifier of [
      "breakerRef",
      "breakerOutcomeReportedRef",
      "breakerRecoveryCorrectRef",
      "breakerRepairStartedRef",
      "breakerCoachStartedRef",
      "breakerShownReportedRef",
      "breakerFreshItemIdRef",
      "breakerFreshRequestedRef",
      "breakerRecoveryVerifiedRef",
      "breakerLifecycleQueueRef",
      "submitInFlightRef",
      "answerEventRef",
      "continuingMappingRef",
      "seedRef",
      "loadedDomainRef",
      "ladderCoachPulledRef",
      "tuneupCompletedRef",
    ]) {
      expect(source, identifier).not.toContain(identifier);
    }
    // The mutation handle survives — PR1 (web) kept it for the exact same
    // reason: `completeTuneup`'s tuneupId argument has to come from
    // somewhere, and the reducer's `terminate()` only carries `run.tuneupId`
    // (a value, not a mutable handle the accept flow can stash into).
    expect(source).toContain("tuneupIdRef");
  });

  it("has no parallel canonical setters, direct submit/hint/breaker mutations, or legacy orchestration helpers", () => {
    for (const forbidden of [
      "setIdx(",
      "setPhase(\"answering\")",
      "setPhase(\"feedback\")",
      "setPhase(\"handoff\")",
      "setPhase(\"breakerRepair\")",
      "setPhase(\"breakerClose\")",
      "setBreaker(",
      "setHasRecorded(",
      "setMissCount(",
      "setShowHint(",
      "setHintItemId(",
      "setHintNextStepIndex(",
      "setHintStepsExhausted(",
      "setHintStepLoading(",
      "setAllMapping(",
      "setDone(",
      "openBreakerOffer(",
      "advanceBreaker(",
      "reportBreakerLifecycle(",
      "escalateBreakerCoach(",
      "closeBreaker(",
      "startBreakerFresh(",
      "startBreakerEasyFinish(",
      "finishBreakerFresh(",
      "finishBreakerEasy(",
      "openBreakerRepair(",
      "clientEventIdFor(",
      "onManipulativeGraded",
    ]) {
      expect(source, forbidden).not.toContain(forbidden);
    }
    // The one allowed `setPhase` is `NativeReprobeOffer`'s own unrelated
    // local phase state ("offer" | "probing" | "submitting" | "result") —
    // confirmed by grep, not by this test (a different lane-local component
    // entirely, never the machine's Phase union).
  });

  it("routes the manipulative item through the machine, not a second direct mutation", () => {
    expect(source).toContain("submitAnswerOverride={submitManipulativeAnswer}");
    expect(manipulativeSource).toContain("submitAnswerOverride");
    expect(manipulativeSource).toContain('status: "queued"');
    expect(manipulativeSource).toContain('status: "graded"');
    expect(manipulativeSource).toContain("if (!submitAnswerOverride)");
    expect(source).toContain("machine.state.item.clientEventId");
    expect(source).toContain("clientEventKey");
    expect(
      source.match(/submissionReplay: machine\.state\.item\.clientEventReplay/g),
    ).toHaveLength(3);
    expect(manipulativeSource).toContain("payloadClientEventReceipt");
    expect(manipulativeSource).toContain("standaloneClientEventReceiptRef");
    expect(source).toContain("latencyMs: args.firstKeyMs");
    expect(source).toContain("thinkTimeMs: args.elapsedMs");
  });

  it("uses the frozen lifecycle retry contract without relaunching a recoverable coach", () => {
    expect(executorSource).toContain("retryBreakerLifecycleWrite({");
    expect(executorSource).toContain('type: "server:lifecycleFailed"');
    expect(breakerHydrationSource).toContain(
      "confirmedLifecycle: episode.confirmedLifecycle",
    );
    expect(source).toContain("breakerLifecycleRecoveryNeeded");
    expect(source).toContain('type: "ui:retryBreakerLifecycle"');
    expect(source).toContain(
      "That step couldn’t be saved yet. Your work is still here.",
    );

    const coachStart = executorSource.indexOf('case "launchCoach":');
    const coachEnd = executorSource.indexOf(
      'case "recordBreakerOutcome":',
      coachStart,
    );
    const coach = executorSource.slice(coachStart, coachEnd);
    // The persistent opener records coach_escalated BEFORE it opens the chat
    // (the server's framing check depends on it); the step-in opens first.
    const stepInAt = coach.indexOf("host.onCoach();");
    const opener = coach.slice(0, stepInAt);
    expect(opener).toContain('command.entry === "persistent"');
    expect(opener.indexOf("await writeBreakerLifecycle(")).toBeLessThan(
      opener.indexOf('host.onCoach("persistent");'),
    );
    expect(opener.indexOf('host.onCoach("persistent");')).toBeLessThan(
      opener.indexOf('type: "server:coachOpened"'),
    );
    const stepIn = coach.slice(stepInAt);
    expect(stepIn.indexOf("host.onCoach();")).toBeLessThan(
      stepIn.indexOf('type: "server:coachOpened"'),
    );
    expect(stepIn.indexOf('type: "server:coachOpened"')).toBeLessThan(
      stepIn.indexOf("await persistBreakerLifecycle("),
    );
  });

  it("gives every durably queued answer an enabled advance without claiming a grade", () => {
    expect(source).toContain('phase === "queued"');
    expect(source).toContain("guardedQueuedNext");
    expect(source).toContain("Saved — you're offline");
    expect(source).toContain(
      'accessibilityLabel={isLast ? "Finish practice" : "Next question"}',
    );
    const answerAreaStart = source.indexOf("function AnswerArea(");
    const answerAreaEnd = source.indexOf("function ConfidenceSegments(", answerAreaStart);
    const answerArea = source.slice(answerAreaStart, answerAreaEnd);
    expect(answerArea).toContain('const isAnswering = phase === "answering";');
    expect(answerArea).toContain("if (!isAnswering) return null;");
    expect(answerArea).toContain("enabled={isAnswering && !busy}");
  });

  it("clears lane-local item state before every machine-owned advance", () => {
    const start = source.indexOf("const advance = useCallback");
    const end = source.indexOf(
      "// The three-miss breaker is now entirely machine-owned",
      start,
    );
    const advance = source.slice(start, end);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(advance).toContain("resetItemHostState();");
    expect(advance).not.toContain("setMappingRetry(");
    const resetStart = source.indexOf("const resetItemHostState = useCallback");
    const resetEnd = source.indexOf(
      "// The `loadRun` half of `PracticeHostBindings`",
      resetStart,
    );
    const reset = source.slice(resetStart, resetEnd);
    expect(reset).toContain("setError(null);");
  });

  it("clears a mapping-confirm screen whenever the mapping answer settles", () => {
    const settlements =
      source.match(
        /setMappingRetry\(false\);\s*machine\.send\(\{\s*type: "lane:mappingAnswered"/g,
      ) ?? [];
    expect(settlements).toHaveLength(2);
  });

  it("maps native timing readings into the durable outbox field names", () => {
    expect(source).not.toContain("...timing,");
    expect(source.match(/latencyMs:\s*timing\.firstKeyMs/g)).toHaveLength(2);
    expect(source.match(/thinkTimeMs:\s*timing\.elapsedMs/g)).toHaveLength(2);
  });

  it("keeps host item-count removal and the machine delta in one synchronous branch", () => {
    const start = source.indexOf("const onReportHelpUsed = useCallback");
    const end = source.indexOf(
      '// "I haven\'t learned this yet"',
      start,
    );
    const helpUsed = source.slice(start, end);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    // Both the withdraw-on-undo and append-on-report branches route the
    // queue mutation through the shared reducer (shared/practice/sessionMachine.ts)
    // rather than a raw `setItems(...)` slice/splice — that centralization is
    // the whole point of the extraction, so this guard now pins the dispatch
    // calls instead of the setState calls they replaced.
    expect(helpUsed).toContain('dispatchQueue({ type: "lastItemWithdrawn" });');
    expect(helpUsed).toContain(
      'dispatchQueue({ type: "itemAppended", item: retry });',
    );
    expect(helpUsed).toContain(
      'machine.send({ type: "run:itemCountAdjusted", delta: -1 });',
    );
    expect(helpUsed).toContain(
      'machine.send({ type: "run:itemCountAdjusted", delta: 1 });',
    );
    expect(helpUsed).not.toContain("setItems(");
    expect(helpUsed).not.toContain("let withdrew");
  });

  it("hides its own don't-know skip link while offline, not just the pad items' (acceptance #7)", () => {
    expect(manipulativeSource).toMatch(
      /const showSkip =\s*!!onDontKnow && online &&/,
    );
  });

  it("threads Quick Facts containment into every canonical entry point (reducer-level suppression is covered by shared/practiceMachine.test.ts's own 'Quick Facts containment' suite)", () => {
    // The reducer's OWN suppression logic (a threshold miss never opens a
    // breaker when `run.suppressBreaker` is true) is already exhaustively
    // covered against the real reducer in shared/practiceMachine.test.ts. The
    // native-specific seam this guards is narrower but just as capable of
    // regressing silently: every host call site that constructs canonical
    // state must actually SET suppressBreaker from `quickFacts`, or the
    // reducer's containment logic never even sees it asked for.
    expect(source).toContain("suppressBreaker: quickFacts");
    const threaded = source.match(/suppressBreaker:\s*(?:quickFacts|Boolean\(quickFacts\))/g) ?? [];
    // The initial newPracticeState() call, plus every OutboxAnswer-adjacent
    // entry construction (ordinary ui:submit routing, the breaker fresh/easy
    // direct-mutation args, and the manipulative submit-context builder).
    expect(threaded.length).toBeGreaterThanOrEqual(4);
  });

  it("keeps a reasonable effect-count ceiling that still allows legitimate native UI effects", () => {
    // Matches web's practiceMachineOwnership.test.ts methodology exactly:
    // `\buseEffect\(` never matches `useLayoutEffect(` (no word boundary
    // between "Layout" and "Effect"), so the one host-bindings layout effect
    // is deliberately excluded from this ceiling.
    const effects = source.match(/\buseEffect\(/g) ?? [];
    expect(effects.length).toBeLessThanOrEqual(16);
    // And exactly one layout effect — the host bindings installer — not two
    // (a second would mean something is racing the bindings install).
    const layoutEffects = source.match(/\buseLayoutEffect\(/g) ?? [];
    expect(layoutEffects.length).toBe(1);
  });

describe("native practice.tsx persistent opener", () => {
  it("an opener whose step could not be saved offers Keep practicing beside Try again", () => {
    const recovery = source.indexOf("That step couldn’t be saved yet. Your work is still here.") >= 0
      ? source.indexOf("That step couldn’t be saved yet. Your work is still here.")
      : source.indexOf("That step couldn&apos;t be saved yet. Your work is still here.");
    expect(recovery).toBeGreaterThanOrEqual(0);
    const block = source.slice(recovery, recovery + 2000);
    expect(block).toContain('type: "ui:retryBreakerLifecycle"');
    expect(block).toContain('breaker.entry === "persistent"');
    expect(block).toContain('type: "ui:breakerStop"');
    expect(block).toContain('breakerControlLabel("continue")');
  });

  it("a tutor error keeps the opener's chat open, like the step-in's (no silent close)", () => {
    const send = source.indexOf("const onHandoffSend = useCallback(");
    expect(send).toBeGreaterThanOrEqual(0);
    const body = source.slice(send, source.indexOf("}, [", send));
    expect(body).not.toContain("ui:breakerStop");
    expect(body).toContain("Couldn't reach the tutor — check your connection.");
  });

  it("a breaker item saved offline finishes the breaker (its close card), never the run", () => {
    // The queued CTA in CtaLane: on a breaker's own item it sends
    // ui:breakerClose (onRecoveryDone = finishBreakerItem), so the opener's
    // "Saved." close line shows; `advance` would end the run instead.
    const queued = source.indexOf("const guardedQueuedNext = useGuardedPracticeAction(");
    expect(queued).toBeGreaterThanOrEqual(0);
    expect(source.slice(queued, queued + 200)).toContain("recoveryMode ? onRecoveryDone : onNext");
    expect(source).toContain("onRecoveryDone={finishBreakerItem}");
    expect(source).toContain("recoveryMode={onBreakerItem}");
  });

  it("sends the opener flag under the ONE shared rule", () => {
    expect(source).toContain("...persistentOpenerArg({");
    expect(source).not.toMatch(/persistentOpener:\s*true/);
  });

  it("parses every tutor response through the shared handoffTurnOutcome", () => {
    const send = source.indexOf("const onHandoffSend = useCallback(");
    const body = source.slice(send, source.indexOf("}, [", send));
    expect(body).toContain("handoffTurnOutcome(");
    expect(body).not.toContain('typeof data.reply === "string"');
  });

  it("the opener's \"I've got it\" waits for the shared persistentChatFreshOffered rule", () => {
    expect(source).toContain("persistentChatFreshOffered(handoff)");
  });

  it("keeps the opener's last tutor reply on screen until the scholar taps on", () => {
    const send = source.indexOf("const onHandoffSend = useCallback(");
    const body = source.slice(send, source.indexOf("}, [", send));
    expect(body).toContain("turn.ended && breakerChatEndsOnReply(handoff.entryMode)");
    const ended = source.search(/!show(Handoff)?Composer && handoff\.entryMode === "persistent" \? \(/);
    expect(ended).toBeGreaterThanOrEqual(0);
    const block = source.slice(ended, ended + 700);
    expect(block).toContain("onPress={onFreshVariant}");
    expect(block).toMatch(/I(&apos;|\\u2019)ve got it — try a fresh one/);
  });

  it("the worked step offers its own answer's operator keys", () => {
    expect(source).toContain("operatorKeys={stepOperatorKeys(active)}");
    const controls = readFileSync(
      resolve(repoRoot, "native/src/components/practice/NativePracticeControls.tsx"),
      "utf8",
    );
    expect(controls).toContain("onChange(applyStepOperatorKey(value, key))");
    // Shown with the pad AND with a hardware keyboard (whose "-" is only a sign).
    expect(controls.split("{extraKeyRows}").length - 1).toBe(2);
  });

  it("scrolls the chat to its newest content as it grows", () => {
    expect(source).toContain("if (handoff) scrollRef.current?.scrollToEnd(");
    expect(source).toContain("onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}");
  });

  it("shows the opener's worked-step result above its chat", () => {
    const at = source.indexOf('{handoff?.entryMode === "persistent" && hintRungs.length > 0 ? (');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(source.slice(at, at + 200)).toContain("<HintLadderSteps");
  });

  it("a worked-step field keeps keyboard focus: no Return catcher beside it", () => {
    // HardwareReturnAdvance mounts an off-screen focused field when its button
    // enables, which took focus from the answer field after the first key.
    const checks = source.split('label="Check this step"').slice(1);
    expect(checks).toHaveLength(2);
    for (const after of checks) {
      const props = after.slice(0, after.indexOf("/>"));
      expect(props).not.toContain("captureReturn");
    }
    // Return still checks from the field itself.
    for (const head of source.split('label="Check this step"').slice(0, 2)) {
      expect(head.slice(-900)).toMatch(/onSubmit=\{(check|onCheck)\}/);
    }
  });

  it("the opener rides the load's own run:loaded, behind its id check", () => {
    expect(executorSource).toContain("opener: loaded.opener,");
    expect(executorSource).not.toContain("dispatch(openerHydrationEvent(");
  });

  it("a thrown fresh-problem request is a failure the card retries, bounded by a timeout", () => {
    const at = executorSource.indexOf('case "serveBreakerFresh": {');
    const body = executorSource.slice(at, executorSource.indexOf('case "serveBreakerEasy": {', at));
    expect(body).toContain("withPracticeSubmitTimeout(");
    expect(body).toContain('dispatch({ type: "server:breakerFreshFailed", id: command.id });');
  });

  it("bounds the tutor chat request so a stall reaches the existing catch", () => {
    const send = source.indexOf("const onHandoffSend = useCallback(");
    const body = source.slice(send, source.indexOf("}, [", send));
    expect(body).toContain("await withAbortTimeout((signal) =>");
    expect(body).toContain("HANDOFF_FETCH_TIMEOUT_MS);");
    expect(body).toContain("Couldn't reach the tutor — check your connection.");
  });

  it("derives the easy exit under a breaker's fresh item from breakerControls", () => {
    expect(source).toContain(
      'breakerControls(breaker.flow, true, breaker.entry).peers.includes("easyFinish")',
    );
  });

  it("drops the retry nudge under the opener's one fresh problem (it offers no retry)", () => {
    expect(source).toContain("openerFreshItem={");
    expect(source).toContain("if (openerFreshItem && !nearMiss) return null;");
  });
});
});
