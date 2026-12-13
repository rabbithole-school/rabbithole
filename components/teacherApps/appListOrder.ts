// The order of the teacher Apps list when it mixes catalog apps with apps
// scholars built (All, Archived): catalog apps first, in the chosen sort, then
// scholar-built apps in the order the server pages them. Catalog rows always
// come whole, so "Show more" only ever appends scholar rows at the bottom and
// nothing already on screen moves — which is also why scholar rows are never
// re-sorted by name or edit time here: the server walks them by session start
// (newest or oldest first), and there is no index to page them by edit time.
// "Most played" is the one exception, and only on By scholars (no catalog
// rows): `sortByPlaying` below.

export type ListItem<C, S> =
  | { kind: "catalog"; row: C }
  | { kind: "scholar"; app: S };

/** Name (A–Z, the default), by when the app was added, by its last edit, or
 *  (scholar-built apps only) by time played. */
export type AppSort = "name" | "newest" | "oldest" | "edited" | "played";

export type SortableCatalogRow = {
  name: string;
  createdAt: number;
  /** null when the app records no edit (web and native apps). */
  lastEditedAt: number | null;
};

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/** Catalog rows in the chosen order. An app with no recorded edit sorts by
 *  when it was added; ties fall back to the name so the order is stable.
 *  Catalog apps record no play time, so "played" keeps them A–Z. */
export function sortCatalog<C extends SortableCatalogRow>(
  catalog: ReadonlyArray<C>,
  sort: AppSort,
): C[] {
  const edited = (row: C) => row.lastEditedAt ?? row.createdAt;
  const compare: (a: C, b: C) => number =
    sort === "newest"
      ? (a, b) => b.createdAt - a.createdAt || byName(a, b)
      : sort === "oldest"
        ? (a, b) => a.createdAt - b.createdAt || byName(a, b)
        : sort === "edited"
          ? (a, b) => edited(b) - edited(a) || byName(a, b)
          : byName;
  return [...catalog].sort(compare);
}

export function appListItems<C extends SortableCatalogRow, S>(
  catalog: ReadonlyArray<C>,
  scholarApps: ReadonlyArray<S>,
  sort: AppSort = "name",
): ListItem<C, S>[] {
  return [
    ...sortCatalog(catalog, sort).map((row) => ({ kind: "catalog" as const, row })),
    ...scholarApps.map((app) => ({ kind: "scholar" as const, app })),
  ];
}

/** Building vs playing, in ms (convex/scholarBuiltApps.ts → AppTimeSplit). */
type Split = { buildingMs: number; playingMs: number };

/**
 * Scholar-built apps under "Most played": most playing time first, then most
 * building time, each in the window the bars show. `timeOf` is a row's exact
 * split once its read has landed; until then `estimateOf` stands in for its
 * playing time (its on-screen time, which playing never exceeds, so a row
 * only moves down when its real time arrives). Ties keep the incoming order,
 * so apps with no time stay in the walk's order and "Show more" appends them.
 */
export function sortByPlaying<S>(
  apps: ReadonlyArray<S>,
  timeOf: (app: S) => Split | undefined,
  estimateOf: (app: S) => number,
): S[] {
  const keyOf = (app: S): Split =>
    timeOf(app) ?? { buildingMs: 0, playingMs: estimateOf(app) };
  return apps
    .map((app, index) => ({ app, index, key: keyOf(app) }))
    .sort(
      (a, b) =>
        b.key.playingMs - a.key.playingMs ||
        b.key.buildingMs - a.key.buildingMs ||
        a.index - b.index,
    )
    .map(({ app }) => app);
}
