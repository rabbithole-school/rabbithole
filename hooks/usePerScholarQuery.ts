"use client";

/**
 * One subscription per scholar for a `{ scholarId, ... } -> result` query, for a
 * class read too heavy to batch: the Skills pages' Pace lens walks each
 * scholar's practice attempts or science notes, and 64 scholars in one query
 * can pass Convex's per-query read limits. A scholar's new work re-runs only
 * their own query, not the whole class's.
 *
 * Keyed on the function NAME and the joined ids, as useBatchedScholarRows
 * (components/rounds/useScholarBatches.ts) is: `api.foo.bar` hands back a new
 * object on every access, and `useQueries` re-subscribes, in a loop, whenever
 * the request map is a new object.
 */

import { useMemo } from "react";
import { useQueries } from "convex/react";
import {
  getFunctionName,
  makeFunctionReference,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
} from "convex/server";

type ScholarQuery = FunctionReference<"query", "public", { scholarId: string }>;

/**
 * Each scholar's answer by id: undefined while it loads, an Error when it was
 * refused. Pass null to read nothing (the lens is off, or the roster loads).
 * `sharedArgs` are the query's other arguments, the same for every scholar
 * (e.g. `{ framework }`).
 */
export function usePerScholarQuery<Q extends ScholarQuery>(
  query: Q,
  scholarIds: readonly string[] | null,
  sharedArgs?: Omit<FunctionArgs<Q>, "scholarId">,
): Record<string, FunctionReturnType<Q> | Error | undefined> {
  const queryName = getFunctionName(query);
  const key = scholarIds === null ? "" : scholarIds.join(",");
  // A string, so a fresh `{ framework }` object each render keeps the map.
  const sharedKey = sharedArgs ? JSON.stringify(sharedArgs) : "";
  const requests = useMemo(() => {
    const ref = makeFunctionReference<"query">(queryName);
    const shared = sharedKey ? (JSON.parse(sharedKey) as Record<string, unknown>) : {};
    const out: Record<string, { query: FunctionReference<"query">; args: Record<string, unknown> }> = {};
    for (const scholarId of key ? key.split(",") : []) out[scholarId] = { query: ref, args: { ...shared, scholarId } };
    return out;
  }, [key, queryName, sharedKey]);
  return useQueries(requests as Parameters<typeof useQueries>[0]) as Record<
    string,
    FunctionReturnType<Q> | Error | undefined
  >;
}
