/**
 * The shared worlds as an art room vignette (the "world" type in
 * shared/vignettes.ts, Dec 2026): a world on the wall that scholars add to
 * from their BunnyPads for a whole slot (convex/worlds.ts).
 *
 * This file is the list the art room, Daily themes and the Slack aide need:
 * ids, names and taglines. The worlds themselves (their rules, drawing and
 * editor) live in shared/worlds/ and components/worlds/, which are heavy, so
 * nothing here imports them; a test keeps the two lists in step
 * (shared/worldVignettes.test.ts).
 */

export const WORLD_ITEMS = [
  "orbit-garden",
  "market-square",
  "robot-yard",
  "bond-beaker",
  "planet-nursery",
  "crater-moon",
  "sail-to-india",
  "message-in-a-bottle",
] as const;
export type WorldItem = (typeof WORLD_ITEMS)[number];

/** Each world's name and tagline, as its definition in shared/worlds/<id>/def.ts has them. */
export const WORLD_INFO: Record<WorldItem, { name: string; tagline: string }> = {
  "orbit-garden": { name: "Orbit garden", tagline: "Launch a moon and see if it stays in orbit." },
  "market-square": { name: "Market Square", tagline: "Run a stall: pick a spot, fill your shelf, set your prices." },
  "robot-yard": {
    name: "The robot yard",
    tagline: "Build a robot from a few rule cards and see how much of the yard it can paint.",
  },
  "bond-beaker": {
    name: "Bond beaker",
    tagline: "Design a sticky particle and see what it builds with everyone else's.",
  },
  "planet-nursery": {
    name: "Planet nursery",
    tagline: "Release a rock into a young solar system and see if it grows into a planet.",
  },
  "crater-moon": { name: "Crater moon", tagline: "Send a space rock and see what crater it makes." },
  "sail-to-india": { name: "Sailing to India", tagline: "Point a ship out of Lisbon. Will the winds carry it to India?" },
  "message-in-a-bottle": {
    name: "Message in a bottle",
    tagline: "Throw a bottle into the Pacific and see where the currents take it.",
  },
};

export function isWorldItem(value: unknown): value is WorldItem {
  return typeof value === "string" && (WORLD_ITEMS as readonly string[]).includes(value);
}
