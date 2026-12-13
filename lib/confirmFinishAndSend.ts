import { FINISH_AND_SEND_CONFIRM } from "@/shared/finishAndSend";

/** Ask before finishing an activity with no rubric (shared/finishAndSend.ts),
 *  or, given `SEND_APP_CONFIRM`, before sending an app to the teacher.
 *  The browser's own confirm, like the other confirmations here. */
export function confirmFinishAndSend(
  copy: { title: string; body: string } = FINISH_AND_SEND_CONFIRM,
): boolean {
  if (typeof window === "undefined") return false;
  return window.confirm(`${copy.title}\n\n${copy.body}`);
}
