"use client";

import { useMemo, useState } from "react";
import { useQueries } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type {
  ScholarAppDetail,
  ScholarAppRowTime,
  ScholarBuiltApp,
} from "@/convex/scholarBuiltApps";
import {
  nextHeldSplits,
  type AppTimeWindow,
  type HeldSplits,
} from "@/components/teacherApps/appTime";
import { useSmoothedQuery } from "@/hooks/useSmoothedQuery";

/**
 * One scholar-built app's time and learning contract
 * (`scholarBuiltApps.appDetail`), read by its row and by its drawer. Both pass
 * the page's hour-rounded clock, so they share one subscription per app and
 * re-read once an hour; the smoothing keeps the last answer on screen while
 * the new hour loads, so the time never blinks out. `undefined` while loading;
 * `null` when the app is gone or out of the caller's reach.
 */
export function useScholarAppDetail(
  sessionId: Id<"sessions"> | null,
  hourNow: number,
): ScholarAppDetail | null | undefined {
  return useSmoothedQuery(
    api.scholarBuiltApps.appDetail,
    sessionId === null ? "skip" : { sessionId, now: hourNow },
    // The app is the subject; the clock is only the clock.
    { resetKey: sessionId },
  ) as ScholarAppDetail | null | undefined;
}

/**
 * One Apps list row's light read (`scholarBuiltApps.appRowTime`): its newest
 * frame and the chosen window's building vs playing. Rows never subscribe to
 * the drawer's full `appDetail`, so a page of rows stays cheap while scholars
 * build. The window is part of the reset key, so switching it never shows the
 * other window's bar under the new label.
 */
export function useScholarAppRow(
  sessionId: Id<"sessions">,
  hourNow: number,
  window: AppTimeWindow,
): ScholarAppRowTime | null | undefined {
  return useSmoothedQuery(
    api.scholarBuiltApps.appRowTime,
    { sessionId, now: hourNow, window },
    { resetKey: `${sessionId}:${window}` },
  ) as ScholarAppRowTime | null | undefined;
}

/**
 * Many rows' reads at once, for the page's "Most played" order: the same
 * `appRowTime` read each row makes for its bar, with the same args, so the
 * Convex client shares one subscription per row and ranking costs no extra
 * query. Splits hold across the hourly clock tick and drop when the window
 * changes (`nextHeldSplits`). A row whose read hasn't landed is in neither
 * `splits` nor `missing`; one whose read answered null is `missing`.
 */
export function useScholarAppRowTimes(
  sessionIds: readonly Id<"sessions">[],
  hourNow: number,
  window: AppTimeWindow,
): Pick<HeldSplits, "splits" | "missing"> {
  const idsKey = sessionIds.join(",");
  const requests = useMemo(
    () =>
      Object.fromEntries(
        (idsKey === "" ? [] : (idsKey.split(",") as Id<"sessions">[])).map(
          (sessionId) => [
            sessionId,
            {
              query: api.scholarBuiltApps.appRowTime,
              args: { sessionId, now: hourNow, window },
            },
          ],
        ),
      ),
    [idsKey, hourNow, window],
  );
  const live = useQueries(requests) as Record<string, unknown>;
  // Adjust state during render, as useSmoothedQuery does: nextHeldSplits
  // returns the same object when nothing changed, so this settles.
  const [held, setHeld] = useState<HeldSplits>(() => ({
    window,
    splits: new Map(),
    missing: new Set(),
  }));
  const next = nextHeldSplits(held, window, live);
  if (next !== held) setHeld(next);
  return next;
}

/**
 * Cards (`scholarBuiltApps.appCard`) for "Most played" rows the paged walk
 * has not loaded, one read per app so no read carries more than one app's
 * code. A card that has landed is in the map (null when the session is not a
 * card the caller may read); one still loading is absent. A failed read
 * throws, as `useQuery` does, so it reaches the page's error boundary rather
 * than reading as "not an app". Card reads take no clock, so a row keeps its
 * answer while others are added or dropped.
 */
export function useScholarAppCards(
  sessionIds: readonly Id<"sessions">[],
): ReadonlyMap<string, ScholarBuiltApp | null> {
  const idsKey = sessionIds.join(",");
  const requests = useMemo(
    () =>
      Object.fromEntries(
        (idsKey === "" ? [] : (idsKey.split(",") as Id<"sessions">[])).map(
          (sessionId) => [
            sessionId,
            { query: api.scholarBuiltApps.appCard, args: { sessionId } },
          ],
        ),
      ),
    [idsKey],
  );
  const live = useQueries(requests) as Record<
    string,
    ScholarBuiltApp | null | undefined | Error
  >;
  const cards = new Map<string, ScholarBuiltApp | null>();
  for (const [sessionId, value] of Object.entries(live)) {
    if (value instanceof Error) throw value;
    if (value !== undefined) cards.set(sessionId, value);
  }
  return cards;
}
