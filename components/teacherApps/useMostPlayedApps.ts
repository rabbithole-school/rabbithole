"use client";

/**
 * The Apps page's By scholars list under "Most played": apps by their
 * playing time in the bars' window, most first, then by building time; apps
 * with no time there follow in the paged walk's order (newest first).
 *
 *   • `scholarBuiltApps.playedForScholars` names every played app (the walk
 *     pages by session start, so an older app played this week could sit
 *     pages down), with its on-screen time and no card.
 *   • Those and every row the walk has loaded are one list, ordered by each
 *     row's exact split from `appRowTime`, the read its own bar makes
 *     (useScholarAppRowTimes shares those subscriptions), through
 *     `sortByPlaying`. So an app the ranking left out (past its read budget)
 *     still lands in place once the walk loads it.
 *   • A row whose time read answers null (a starter copy nobody changed)
 *     is not an app, so it leaves the list before the page is cut and the
 *     next app fills its place.
 *   • Cards come from the walk when it has loaded the app, else one
 *     `appCard` read per row shown, so no read carries more than one app's
 *     code.
 *
 * One count says how many rows to show; "Show more" adds a page, and the
 * walk keeps loading until the list can fill it or the walk runs out (a walk
 * page can hold only apps already ranked, which would otherwise make "Show
 * more" show nothing).
 */

import { useEffect, useState } from "react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type {
  PlayedScholarApp,
  ScholarBuiltApp,
} from "@/convex/scholarBuiltApps";
import type { AppTimeWindow } from "@/components/teacherApps/appTime";
import { sortByPlaying } from "@/components/teacherApps/appListOrder";
import {
  useScholarAppCards,
  useScholarAppRowTimes,
} from "@/components/teacherApps/useScholarAppDetail";
import { useSmoothedQuery } from "@/hooks/useSmoothedQuery";

type Walk = {
  results: ScholarBuiltApp[];
  status: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted";
  loadMore: (numItems: number) => void;
};

export type MostPlayedApps = {
  /** The rows to show, in order. */
  rows: ScholarBuiltApp[];
  /** Nothing to show yet: the ranking or its first cards are loading. */
  pending: boolean;
  /** There are rows past the ones shown, or the walk may hold more. */
  more: boolean;
  /** Rows "Show more" asked for are on their way. */
  loadingMore: boolean;
  showMore: () => void;
  /** The card for `keepId` (the open drawer's app), wherever it now sits;
   *  null when it is gone or archived, undefined while loading. */
  kept: ScholarBuiltApp | null | undefined;
};

export function useMostPlayedApps({
  enabled,
  scholarIds,
  scopeKey,
  learningContract,
  timeWindow,
  hourNow,
  walk,
  pageSize,
  keepId,
}: {
  enabled: boolean;
  scholarIds: Id<"users">[];
  /** Names the scope (the subject), for resetting what is held. */
  scopeKey: string;
  learningContract: "with" | "without" | undefined;
  timeWindow: AppTimeWindow;
  hourNow: number;
  walk: Walk;
  pageSize: number;
  /** An app whose card stays read wherever it sits, so an open drawer
   *  survives the app moving below the rows shown. */
  keepId: Id<"sessions"> | null;
}): MostPlayedApps {
  const played = useSmoothedQuery(
    api.scholarBuiltApps.playedForScholars,
    enabled
      ? {
          scholarIds,
          now: hourNow,
          window: timeWindow,
          ...(learningContract ? { learningContract } : {}),
        }
      : "skip",
    // The scope and the contract filter are the subject; the clock and the
    // window keep the last ranking on screen while the next one loads.
    { resetKey: `${scopeKey}|${learningContract ?? "any"}` },
  ) as PlayedScholarApp[] | undefined;
  const ready = enabled && played !== undefined;

  // Every candidate row: the ranked apps (their on-screen time stands in
  // until their exact split lands, and playing never exceeds it), then the
  // walk's others (no time expected).
  const rankedIds = new Set(played?.map((p) => String(p.sessionId)) ?? []);
  const candidates: { sessionId: Id<"sessions">; estimate: number }[] = ready
    ? [
        ...played.map((p) => ({ sessionId: p.sessionId, estimate: p.onScreenMs })),
        ...walk.results
          .filter((app) => !rankedIds.has(app.sessionId))
          .map((app) => ({ sessionId: app.sessionId, estimate: 0 })),
      ]
    : [];
  const { splits, missing } = useScholarAppRowTimes(
    candidates.map((c) => c.sessionId),
    hourNow,
    timeWindow,
  );
  const ordered = sortByPlaying(
    candidates.filter((c) => !missing.has(c.sessionId)),
    (c) => splits.get(c.sessionId),
    (c) => c.estimate,
  );

  // How many rows to show: a page, plus a page per "Show more"; back to one
  // page when the list itself changes (adjust state during render).
  const listKey = `${scopeKey}|${learningContract ?? "any"}|${timeWindow}|${enabled}`;
  const [shown, setShown] = useState({ key: listKey, count: pageSize });
  if (shown.key !== listKey) setShown({ key: listKey, count: pageSize });
  const count = shown.key === listKey ? shown.count : pageSize;

  const page = ordered.slice(0, count);
  const walkedById = new Map(walk.results.map((app) => [app.sessionId, app]));
  const cardIds = page
    .map((c) => c.sessionId)
    .filter((id) => !walkedById.has(id));
  // The open drawer's app: read wherever it now sits, even off the list, so
  // the drawer closes only when the app is gone or archived.
  if (keepId !== null && !walkedById.has(keepId) && !cardIds.includes(keepId)) {
    cardIds.push(keepId);
  }
  const cards = useScholarAppCards(cardIds);
  const cardOf = (id: Id<"sessions">) => walkedById.get(id) ?? cards.get(id);

  const rows: ScholarBuiltApp[] = [];
  let loading = false;
  for (const { sessionId } of page) {
    const card = cardOf(sessionId);
    if (card === undefined) loading = true;
    // Null or archived: not a card after all, or put away since the ranking
    // ran. Its time read says so too, and then it leaves the list above.
    else if (card !== null && card.archivedAt === null) rows.push(card);
  }

  const walkCanLoad = walk.status === "CanLoadMore";
  const fillFromWalk = ready && ordered.length < count && walkCanLoad;
  const { loadMore } = walk;
  useEffect(() => {
    if (fillFromWalk) loadMore(pageSize);
  }, [fillFromWalk, loadMore, pageSize]);

  const keptCard = keepId === null ? null : cardOf(keepId);
  return {
    rows,
    pending: enabled && (!ready || (loading && rows.length === 0)),
    more:
      ready &&
      (ordered.length > count ||
        walkCanLoad ||
        walk.status === "LoadingMore"),
    loadingMore:
      ready && (loading || fillFromWalk || walk.status === "LoadingMore"),
    showMore: () => setShown({ key: listKey, count: count + pageSize }),
    kept:
      keptCard === undefined
        ? undefined
        : keptCard && keptCard.archivedAt === null
          ? keptCard
          : null,
  };
}
