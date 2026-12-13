// The display kind of a Debrief Key Moment, read from fields the observer
// already writes, and the one order both Key Moments reads use: kind first,
// then newest. There is no score. The kind order is the whole ranking, so a
// teacher can predict where a moment will land.

export type MomentKind =
  | "misconception"
  | "breakthrough"
  | "mastery"
  | "signal"
  | "insight";

/**
 * Best first. A misconception is the thing to catch and re-teach, a
 * cross-domain insight and a depth breakthrough are the things to celebrate
 * or extend, a learning signal is context, and routine mastery comes last.
 */
export const MOMENT_KIND_ORDER: readonly MomentKind[] = [
  "misconception",
  "insight",
  "breakthrough",
  "signal",
  "mastery",
];

/** Bloom's level 4 and above (of 0–5) reads as a breakthrough. */
const BREAKTHROUGH_LEVEL = 4;

export function masteryMomentKind(o: {
  masteryLevel: number;
  evidenceType: string;
}): MomentKind {
  if (o.evidenceType === "misconception_signal") return "misconception";
  return o.masteryLevel >= BREAKTHROUGH_LEVEL ? "breakthrough" : "mastery";
}

/** Sort comparator: kind order, then the newest moment first. */
export function byKindThenNewest(
  a: { kind: MomentKind; at: number },
  b: { kind: MomentKind; at: number },
): number {
  const rank =
    MOMENT_KIND_ORDER.indexOf(a.kind) - MOMENT_KIND_ORDER.indexOf(b.kind);
  return rank !== 0 ? rank : b.at - a.at;
}
