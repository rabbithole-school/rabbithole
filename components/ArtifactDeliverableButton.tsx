"use client";

import { useState } from "react";
import { Button, Spinner, Stack, Text } from "@chakra-ui/react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { PaperPlaneTilt, WarningCircle } from "@phosphor-icons/react";
import { FlairChips } from "./FlairChips";
import { toaster } from "@/lib/toaster";
import { confirmFinishAndSend } from "@/lib/confirmFinishAndSend";
import {
  FINISH_AND_SEND_LABEL,
  SEND_APP_CONFIRM,
  SEND_APP_LABEL,
} from "@/shared/finishAndSend";
import { useQuestSession } from "./QuestShowing";

export interface ArtifactDeliverableButtonProps {
  sessionId: Id<"sessions">;
  activityId: Id<"activities">;
  artifactId: Id<"artifacts">;
  deliverableSpec: {
    kind: "photo" | "artifact" | "slides" | "text" | "audio" | "map";
    prompt: string;
    mode: "manual" | "auto" | "none";
    criteria: Array<{ id: string; label: string; description?: string }>;
    criteriaStatus?: "pending" | "ready" | "error" | null;
    criteriaError?: string | null;
  };
  /** Flush, submit, and (for rubric-backed work) ask the tutor to check it. */
  onSubmit?: () => Promise<void>;
  /** Finish without checking, even while criteria are still being prepared. */
  finishOnly?: boolean;
  /** The work is the scholar's app in the Workshop: the hand-in reads as
   *  "Send to teacher", a snapshot they keep building after, matching the
   *  BunnyPad builder (shared/finishAndSend.ts SEND_APP_*). */
  sendsApp?: boolean;
  /** When true, the check button is disabled (e.g., a previous AI
   *  response is still streaming). */
  checkDisabled?: boolean;
  /** When true, the AI is mid-stream checking this work. Drives the
   *  button's spinner so the scholar sees the check is in flight. */
  isAiCheckingRubric?: boolean;
  /** False in the teacher remote view: newly earned flair is the scholar's own
   *  live event, so an observer's chips stay static. */
  animateFlairArrivals?: boolean;
}

/**
 * The scholar's submit-and-check affordance for an artifact deliverable, plus
 * the earned flair. The tutor awards a piece of flair per rubric criterion
 * (permanent); un-earned flair is invisible. There is no star meter, no
 * denominator, and no per-criterion verdict list on the scholar surface.
 */
export function ArtifactDeliverableButton({
  sessionId,
  activityId,
  artifactId,
  deliverableSpec,
  onSubmit,
  finishOnly = false,
  sendsApp = false,
  checkDisabled = false,
  isAiCheckingRubric = false,
  animateFlairArrivals = true,
}: ArtifactDeliverableButtonProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRetryingSetup, setIsRetryingSetup] = useState(false);
  const retrySetup = useMutation(api.sessions.ensureActivitySetup);
  const questSession = useQuestSession();

  // Per-artifact deliverable lookup. Earned flair lives here.
  const existing = useQuery(api.deliverables.getForSessionActivity, {
    sessionId,
    activityId,
    artifactId,
  });

  const totalCount = deliverableSpec.criteria.length;
  const finishesActivity = finishOnly || deliverableSpec.mode === "none";

  const flair = (
    <FlairChips
      // Keyed by the document this panel is showing: the tab switch swaps
      // artifactId without remounting, and a stale baseline would treat the
      // other document's existing flair as arriving.
      key={artifactId}
      flairEarned={existing?.flairEarned}
      criteria={deliverableSpec.criteria}
      deliverableId={existing?._id}
      resolved={existing !== undefined}
      animateArrivals={animateFlairArrivals}
      sessionId={sessionId}
    />
  );

  // A Quest's session hands in from the header's "I'm ready to show"
  // (TRA-720), so it never offers Finish and send here, nor while that is
  // still being looked up. Its flair stays; a check that hands nothing in
  // ("Check my work") would stay too.
  if (finishesActivity && questSession !== null) return flair;
  const criteriaUnavailable =
    !finishOnly && deliverableSpec.mode === "auto" && totalCount === 0;
  if (criteriaUnavailable) {
    const setupFailed = deliverableSpec.criteriaStatus === "error";
    return (
      <Stack gap={1.5} align="center">
        <Button
          size="sm"
          variant="outline"
          colorPalette="violet"
          disabled={!setupFailed || isRetryingSetup}
          onClick={async () => {
            if (!setupFailed || isRetryingSetup) return;
            setIsRetryingSetup(true);
            try {
              await retrySetup({
                sessionId,
                retryErroredCriteria: true,
              });
            } catch (error) {
              console.error("Error retrying rubric setup:", error);
              toaster.error({
                title: "Couldn't prepare the check",
                description: "Your work is still saved. Try again in a moment.",
              });
            } finally {
              setIsRetryingSetup(false);
            }
          }}
        >
          {setupFailed && !isRetryingSetup ? (
            <WarningCircle />
          ) : (
            <Spinner size="xs" />
          )}
          {setupFailed ? "Try preparing check again" : "Preparing check…"}
        </Button>
        {setupFailed && deliverableSpec.criteriaError && (
          <Text fontSize="xs" color="red.600" role="alert">
            The check could not be prepared. Your work is still saved.
          </Text>
        )}
      </Stack>
    );
  }

  const runSubmit = async () => {
    if (!onSubmit || checkDisabled || isAiCheckingRubric || isSubmitting) return;
    if (
      finishesActivity &&
      !confirmFinishAndSend(sendsApp ? SEND_APP_CONFIRM : undefined)
    ) {
      return;
    }
    setIsSubmitting(true);
    try {
      await onSubmit();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Stack
      gap={2.5}
      align="center"
      direction={finishOnly ? "row" : undefined}
      wrap={finishOnly ? "wrap" : undefined}
    >
      {flair}
      <Button
        size="sm"
        colorPalette="violet"
        onClick={() => void runSubmit()}
        disabled={!onSubmit || checkDisabled || isAiCheckingRubric || isSubmitting}
        fontFamily="heading"
        fontWeight="600"
      >
        {isSubmitting || isAiCheckingRubric ? (
          <Spinner size="xs" />
        ) : finishesActivity ? (
          <PaperPlaneTilt weight="fill" />
        ) : null}
        {finishesActivity
          ? sendsApp
            ? SEND_APP_LABEL
            : FINISH_AND_SEND_LABEL
          : "Check my work"}
      </Button>
    </Stack>
  );
}
