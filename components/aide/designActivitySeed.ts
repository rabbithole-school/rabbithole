/**
 * "Design an activity with the aide": the words every Skills page (Math,
 * Reading & writing, Science) uses when it hands a scholar's or a group's gaps
 * to the staff aide. Each page decides what counts as a gap; this module owns
 * how the request reads, so the three ask the same way.
 */

export const DESIGN_ACTIVITY_LABEL = "Design an activity with the aide";

// Enough for the aide to plan from without burying the request.
const SEED_LIST_MAX = 8;

/** One thing a request lists: its full line, and its short name in the "And N more" line. */
export interface SeedListItem {
  line: string;
  short: string;
}

/** The request's list, one item a line, the rest named after the first eight. */
export function seedList(items: readonly SeedListItem[]): string {
  const listed = items.slice(0, SEED_LIST_MAX).map((item) => item.line);
  const rest = items.slice(SEED_LIST_MAX).map((item) => item.short);
  return listed.join("\n") + (rest.length > 0 ? `\nAnd ${rest.length} more: ${rest.join(", ")}.` : "");
}

/** How a request about one scholar ends. `what`: what the activity lets them show ("it", "some of these"). */
export function scholarActivityAsk(what: string): string {
  return `Help me design a short activity that would let them show ${what}, and tell me which other scholars in the class it could cover.`;
}

/** How a request about several scholars ends. */
export function groupActivityAsk(what: string): string {
  return `Help me design one activity that would let the group show ${what}.`;
}
