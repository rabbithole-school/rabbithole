// A scholar's free-play lineage: the assignment session an app was built in
// and the free-play copies made from it (`sessions.freePlayOf`). Archive and
// restore act on the whole lineage (sessions.ts), a published app records its
// root (lib/publishedAppSource.ts), and the Apps page sums its time
// (lib/appTime.ts). Here, not in sessions.ts, so a lib read can walk it
// without importing a function module.

import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

// One scholar's free-play lineage is tiny (prod 2026-10-17: one copy, no
// copy-of-a-copy); these bounds only stop a corrupt chain from running away.
const FREE_PLAY_LINEAGE_MAX_HOPS = 20;
const FREE_PLAY_LINEAGE_MAX_SESSIONS = 200;

/**
 * The whole free-play lineage of `session`: walk `freePlayOf` up to the root,
 * then every session of the same scholar that chains back down to it (via
 * the by_free_play_of index). Root first. Archiving only one copy would leave
 * the same app playable in its source (or vice versa), so archive/restore
 * always act on all of them.
 */
export async function freePlayLineage(
  ctx: { db: QueryCtx["db"] },
  session: Doc<"sessions">,
): Promise<Doc<"sessions">[]> {
  const root = await freePlayRoot(ctx, session);
  const lineage: Doc<"sessions">[] = [root];
  const inLineage = new Set<string>([String(root._id)]);
  for (
    let i = 0;
    i < lineage.length && lineage.length < FREE_PLAY_LINEAGE_MAX_SESSIONS;
    i++
  ) {
    const copies = await ctx.db
      .query("sessions")
      .withIndex("by_free_play_of", (q) => q.eq("freePlayOf", lineage[i]._id))
      .take(FREE_PLAY_LINEAGE_MAX_SESSIONS);
    for (const copy of copies) {
      if (copy.userId !== session.userId) continue;
      if (inLineage.has(String(copy._id))) continue;
      inLineage.add(String(copy._id));
      lineage.push(copy);
    }
  }
  return lineage;
}

/** The root of `session`'s free-play lineage: `freePlayOf` walked up while it
 *  stays the same scholar's. */
export async function freePlayRoot(
  ctx: { db: QueryCtx["db"] },
  session: Doc<"sessions">,
): Promise<Doc<"sessions">> {
  let root = session;
  const seen = new Set<string>([String(root._id)]);
  for (let hop = 0; hop < FREE_PLAY_LINEAGE_MAX_HOPS && root.freePlayOf; hop++) {
    const parent = await ctx.db.get(root.freePlayOf);
    if (!parent || parent.userId !== session.userId) break;
    if (seen.has(String(parent._id))) break;
    seen.add(String(parent._id));
    root = parent;
  }
  return root;
}
