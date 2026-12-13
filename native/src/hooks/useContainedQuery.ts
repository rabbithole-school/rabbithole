import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueries, type RequestForQueries } from "convex/react";
import {
  getFunctionName,
  makeFunctionReference,
  type FunctionReference,
  type FunctionReturnType,
} from "convex/server";
import { convexToJson, jsonToConvex, type Value } from "convex/values";

/**
 * A Convex `useQuery` that REPORTS a server error instead of throwing it into
 * render. Native twin of web hooks/useContainedQuery.ts (same contract, same
 * shared subscription — built on the `useQueries` that `useQuery` wraps).
 *
 * Use it for a read that must degrade to an empty state rather than take a
 * screen down — e.g. a NEW query an older backend doesn't have yet ("Could not
 * find public function"), which would otherwise crash the Home on deploy skew.
 */
export function useContainedQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: Query["_args"] | "skip",
): { data: FunctionReturnType<Query> | undefined; error: Error | undefined } {
  const skip = args === "skip";
  // Keyed on the stringified args and the function NAME, like convex's own
  // useQuery: a fresh-but-equal args object each render must not resubscribe.
  const argsKey = JSON.stringify(convexToJson((skip ? {} : args) as Value));
  const queryName = getFunctionName(query);
  const queries = useMemo(
    (): RequestForQueries =>
      skip
        ? {}
        : {
            query: {
              query: makeFunctionReference<"query">(queryName),
              args: jsonToConvex(JSON.parse(argsKey)) as Record<string, Value>,
            },
          },
    [argsKey, queryName, skip],
  );
  const result = useQueries(queries).query;
  return result instanceof Error
    ? { data: undefined, error: result }
    : { data: result as FunctionReturnType<Query> | undefined, error: undefined };
}

/** The last answer a contained read gave, and the args it answered. */
export type HeldAnswer<T> = { key: string; data: T };

/**
 * Pure core of `useContainedQueryHoldingLast`, so the transitions are testable
 * without a renderer. `key` names the args (null while skipped).
 *
 * - A live answer is passed through and held for its key.
 * - While the read is failing, the held answer stands, but ONLY for the same
 *   key: a failure never shows one args set's answer for another (a different
 *   app, a different scholar's saved state).
 * - With nothing held for this key, a failure reads like loading (undefined),
 *   never like an empty answer such as `null`.
 */
export function holdLastAnswer<T>(
  live: { data: T | undefined; error: Error | undefined },
  held: HeldAnswer<T> | null,
  key: string | null,
): { held: HeldAnswer<T> | null; data: T | undefined } {
  if (key === null) return { held: null, data: undefined };
  if (live.data !== undefined) {
    return {
      held:
        held?.key === key && held.data === live.data
          ? held
          : { key, data: live.data },
      data: live.data,
    };
  }
  const sameKey = held?.key === key ? held : null;
  return {
    held: sameKey,
    data: live.error && sameKey ? sameKey.data : undefined,
  };
}

/**
 * `useContainedQuery` for a reader that stays mounted outside a screen's error
 * boundary and must not lose what it is showing on a transient server error:
 * while the read fails, `data` keeps the last answer for the SAME args, and is
 * undefined (loading) when there is none. `error` still reports the failure.
 *
 * Convex does not re-run a query that failed until something it read changes,
 * so `retry` drops the subscription for one render and subscribes again, which
 * runs the query afresh. What is held for these args survives the retry.
 */
export function useContainedQueryHoldingLast<
  Query extends FunctionReference<"query">,
>(
  query: Query,
  args: Query["_args"] | "skip",
): {
  data: FunctionReturnType<Query> | undefined;
  error: Error | undefined;
  retry: () => void;
} {
  const [resubscribing, setResubscribing] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- The skipped render must commit (dropping the failed subscription) before the read subscribes again.
    if (resubscribing) setResubscribing(false);
  }, [resubscribing]);
  const retry = useCallback(() => setResubscribing(true), []);
  const live = useContainedQuery(query, resubscribing ? "skip" : args);
  const key =
    args === "skip"
      ? null
      : `${getFunctionName(query)}:${JSON.stringify(convexToJson(args as Value))}`;
  const [held, setHeld] =
    useState<HeldAnswer<FunctionReturnType<Query>> | null>(null);
  const next = holdLastAnswer(live, held, key);
  if (next.held !== held) setHeld(next.held);
  return { data: next.data, error: live.error, retry };
}
