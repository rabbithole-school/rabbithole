import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ─────────────────────────────────────────────────────────────────────────
// The web twin of the breaker-containment assertions in
// native/src/app/__tests__/practiceMachineOwnership.test.ts.
//
// A breaker episode is scholar-WIDE (the miss streak is counted across every
// lane and domain), but it also outranks loading a run — so it must only own
// the run it actually belongs to. Both surfaces key their practice screen
// WITHOUT the domain, so a domain switch re-renders in place and stale
// breaker state would keep refusing every load, for longer than the episode
// itself lives. Observed in class 2026-09-17: a scholar's seven math domains
// all showed the breaker's close card with no items behind it.
//
// Deliberately a source-shape check, like its native mirror: mounting
// PracticeSession needs ~20 mocked Convex queries, while the property being
// enforced — the clear is dispatched, from the shared predicate, BEFORE the
// run is requested — is a property of the source.
// ─────────────────────────────────────────────────────────────────────────

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const source = readFileSync(
  resolve(repoRoot, "components/practice/PracticeSession.tsx"),
  "utf8",
);

describe("web PracticeSession breaker containment", () => {
  it("clears a non-applicable breaker before asking for a run", () => {
    expect(source).toContain('type: "hydrate:noBreakerForRun"');
    const clear = source.indexOf('type: "hydrate:noBreakerForRun"');
    const load = source.indexOf('type: "run:inputsChanged"', clear);
    expect(clear).toBeGreaterThanOrEqual(0);
    expect(load).toBeGreaterThan(clear);
  });

  it("decides applicability with the ONE shared predicate", () => {
    expect(source).toContain("breakerEpisodeAppliesToRun({");
    // Never a locally re-derived domain comparison against the episode.
    expect(source).not.toMatch(/activeBreakerEpisode\.domain\s*===/);
  });

  it("hydrates only the episode that passed the predicate", () => {
    // The event must carry the FILTERED episode, not the raw query result —
    // that substitution is the whole fix.
    const hydrate = source.indexOf('type: "hydrate:breaker"');
    expect(hydrate).toBeGreaterThanOrEqual(0);
    const block = source.slice(hydrate, hydrate + 900);
    expect(block).toContain("breakerEpisode.triggerAttemptId");
    expect(block).not.toContain("activeBreakerEpisode.triggerAttemptId");
  });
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
    expect(block).toContain("type: \"lane:coachEnded\"");
    expect(block).toMatch(/I(&apos;|\\u2019)ve got it — try a fresh one/);
  });

  it("the worked step accepts exactly the operators its own answer contains", () => {
    const steps = readFileSync(resolve(repoRoot, "components/practice/HintLadderSteps.tsx"), "utf8");
    expect(steps).toContain("const operators = active ? stepOperatorKeys(active) : [];");
    expect(steps).toContain("extraKeys: operators,");
    expect(steps).toContain("applyStepKey(inputBuffer.current, key, operators, applyKey)");
    const hook = readFileSync(resolve(repoRoot, "hooks/useFlatAnswerKeyboard.ts"), "utf8");
    expect(hook).toContain("extraFlatAnswerKey(e.key, extra)");
  });

  it("keeps the newest chat reply and the ended button in view", () => {
    expect(source).toContain("ref={setHandoffListEl}");
    expect(source).toContain("new ResizeObserver(toNewest)");
    expect(source).toContain("if (handoff?.ended) bottomEl?.scrollIntoView");
  });

  it("shows the opener's worked-step result above its chat", () => {
    expect(source).toContain(
      '{handoff?.entryMode === "persistent" && hintRungs.length > 0 ? (\n                  <HintLadderSteps completed={hintRungs} active={null}',
    );
  });

  it("the opener rides the load's own run:loaded, behind its id check", () => {
    const hook = readFileSync(resolve(repoRoot, "hooks/usePracticeMachine.ts"), "utf8");
    expect(hook).toContain("opener: loaded.opener,");
    expect(hook).not.toContain("dispatch(openerHydrationEvent(");
  });

  it("a thrown fresh-problem request is a failure the card retries, bounded by a timeout", () => {
    const hook = readFileSync(resolve(repoRoot, "hooks/usePracticeMachine.ts"), "utf8");
    const at = hook.indexOf('case "serveBreakerFresh": {');
    const body = hook.slice(at, hook.indexOf('case "serveBreakerEasy": {', at));
    expect(body).toContain("withPracticeSubmitTimeout(");
    expect(body).toContain('dispatch({ type: "server:breakerFreshFailed", id: command.id });');
    expect(body.split("server:breakerFreshUnavailable").length - 1).toBe(1);
  });

  it("an offline-saved breaker item finishes the breaker, as on iPad", () => {
    expect(source).toContain("onClick={onBreakerItem ? finishBreakerItem : onNext}");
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

  it("checks an opener response's scope/day only inside the opener branch", () => {
    const opener = source.indexOf('const opener = "opener" in res ? res.opener : undefined;');
    const firstThrow = source.indexOf('throw new Error("Practice run is missing its scope/day identity")');
    expect(opener).toBeGreaterThanOrEqual(0);
    expect(firstThrow).toBeGreaterThan(opener);
  });

  it("drops the retry nudge under the opener's one fresh problem (it offers no retry)", () => {
    expect(source).toContain(
      'breaker?.entry === "persistent" && breaker.flow.stage === "fresh"',
    );
    const nudge = source.indexOf('verdict === "retry" &&');
    expect(source.slice(nudge, nudge + 80)).toContain("!openerFreshItem");
  });
});
