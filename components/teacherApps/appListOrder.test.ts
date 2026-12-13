import { describe, expect, test } from "vitest";
import {
  appListItems,
  sortByPlaying,
  sortCatalog,
  type SortableCatalogRow,
} from "./appListOrder";

type Row = SortableCatalogRow;

const row = (name: string, createdAt = 0, lastEditedAt: number | null = null): Row => ({
  name,
  createdAt,
  lastEditedAt,
});

const names = (items: ReturnType<typeof appListItems<Row, string>>) =>
  items.map((i) => (i.kind === "catalog" ? `c:${i.row.name}` : `s:${i.app}`));

describe("appListItems", () => {
  test("catalog A–Z first, then scholar apps in server order", () => {
    const items = appListItems(
      [row("PressReader"), row("lego spike"), row("Math Academy")],
      ["Star Painter", "Bouncing Sun"],
    );
    expect(names(items)).toEqual([
      "c:lego spike",
      "c:Math Academy",
      "c:PressReader",
      "s:Star Painter",
      "s:Bouncing Sun",
    ]);
  });

  test("loading more scholar apps only appends", () => {
    const catalog = [row("B"), row("A")];
    const first = names(appListItems(catalog, ["new", "older"], "edited"));
    const more = names(appListItems(catalog, ["new", "older", "oldest"], "edited"));
    expect(more.slice(0, first.length)).toEqual(first);
    expect(more.at(-1)).toBe("s:oldest");
  });

  test("newest and oldest order catalog apps by when they were added", () => {
    const catalog = [row("Mid", 20), row("Old", 10), row("New", 30)];
    expect(names(appListItems(catalog, [], "newest"))).toEqual([
      "c:New",
      "c:Mid",
      "c:Old",
    ]);
    expect(names(appListItems(catalog, [], "oldest"))).toEqual([
      "c:Old",
      "c:Mid",
      "c:New",
    ]);
  });

  test("last edited uses the edit time, falling back to when an app was added", () => {
    const catalog = [
      row("Web app added late", 50, null),
      row("Custom edited recently", 10, 90),
      row("Custom never re-edited", 5, 5),
    ];
    expect(names(appListItems(catalog, ["kept in server order"], "edited"))).toEqual([
      "c:Custom edited recently",
      "c:Web app added late",
      "c:Custom never re-edited",
      "s:kept in server order",
    ]);
  });
});

describe("sortByPlaying", () => {
  type App = { id: string };
  const apps = (...ids: string[]): App[] => ids.map((id) => ({ id }));
  const ids = (list: App[]) => list.map((a) => a.id);
  const MIN = 60_000;

  test("most playing time first, then most building time", () => {
    const times: Record<string, { buildingMs: number; playingMs: number }> = {
      a: { buildingMs: 50 * MIN, playingMs: 5 * MIN },
      b: { buildingMs: 0, playingMs: 40 * MIN },
      c: { buildingMs: 9 * MIN, playingMs: 5 * MIN },
    };
    expect(
      ids(sortByPlaying(apps("a", "b", "c"), (x) => times[x.id], () => 0)),
    ).toEqual(["b", "a", "c"]);
  });

  test("a row still loading stands in at its on-screen time, and only moves down", () => {
    const loaded = { b: { buildingMs: 0, playingMs: 20 * MIN } };
    const onScreen: Record<string, number> = { a: 30 * MIN, b: 25 * MIN };
    expect(
      ids(
        sortByPlaying(
          apps("a", "b"),
          (x) => loaded[x.id as "b"],
          (x) => onScreen[x.id] ?? 0,
        ),
      ),
    ).toEqual(["a", "b"]);
    // a's real time lands: 30 min on screen, 25 of them building.
    const landed = { ...loaded, a: { buildingMs: 25 * MIN, playingMs: 5 * MIN } };
    expect(
      ids(
        sortByPlaying(
          apps("a", "b"),
          (x) => landed[x.id as "a" | "b"],
          (x) => onScreen[x.id] ?? 0,
        ),
      ),
    ).toEqual(["b", "a"]);
  });

  test("apps with no time keep the walk's order, so Show more appends", () => {
    const times: Record<string, { buildingMs: number; playingMs: number }> = {
      played: { buildingMs: 0, playingMs: MIN },
    };
    const zero = { buildingMs: 0, playingMs: 0 };
    const first = ids(
      sortByPlaying(
        apps("new", "played", "older"),
        (x) => times[x.id] ?? zero,
        () => 0,
      ),
    );
    expect(first).toEqual(["played", "new", "older"]);
    const more = ids(
      sortByPlaying(
        apps("new", "played", "older", "oldest"),
        (x) => times[x.id] ?? zero,
        () => 0,
      ),
    );
    expect(more).toEqual([...first, "oldest"]);
  });

  test("catalog apps record no play time, so Most played keeps them A–Z", () => {
    expect(
      sortCatalog([row("Zoo"), row("abacus")], "played").map((r) => r.name),
    ).toEqual(["abacus", "Zoo"]);
  });
});
