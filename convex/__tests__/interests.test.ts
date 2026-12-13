import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  PARENT_INTERESTS_LEGEND,
  interestAudienceForRole,
  mergeInterests,
  parentVisibleInterests,
  renderInterestsForPrompt,
  type Interest,
} from "../lib/interests";

const sessionA = "session-a" as Id<"sessions">;
const sessionB = "session-b" as Id<"sessions">;
const sep3 = Date.UTC(2026, 8, 3, 10);
const sep4 = Date.UTC(2026, 8, 4, 10);

function interest(overrides: Partial<Interest> = {}): Interest {
  return {
    label: "rainbows",
    how: "said",
    dates: [sep3],
    sessionIds: [sessionA],
    state: "active",
    ...overrides,
  };
}

describe("mergeInterests", () => {
  test("merges the rainbows fixture across distinct days", () => {
    const first = mergeInterests(
      undefined,
      [{ label: " Rainbows! ", how: "said", words: "I always see rainbows…" }],
      { sessionId: sessionA, at: sep3 },
    );
    const second = mergeInterests(
      first,
      [{ label: "rainbows.", how: "said", words: "new words" }],
      { sessionId: sessionB, at: sep4 },
    );

    expect(second).toEqual([
      {
        label: "Rainbows!",
        how: "said",
        dates: [sep3, sep4],
        sessionIds: [sessionA, sessionB],
        words: "I always see rainbows…",
        state: "active",
        changedBy: "observer",
      },
    ]);
  });

  test("replaying the tardigrade menu choice does not duplicate evidence", () => {
    const once = mergeInterests(
      undefined,
      [{ label: "tardigrades", how: "menu" }],
      { sessionId: sessionA, at: sep3 },
    );
    expect(
      mergeInterests(once, [{ label: "tardigrades", how: "menu" }], {
        sessionId: sessionA,
        at: sep3,
      }),
    ).toEqual(once);
  });

  test("upgrades menu to said and never downgrades said to menu", () => {
    const upgraded = mergeInterests(
      [interest({ how: "menu" })],
      [{ label: "rainbows", how: "said", words: "I love rainbows" }],
      { sessionId: sessionB, at: sep4 },
    );
    expect(upgraded[0].how).toBe("said");
    expect(upgraded[0].words).toBe("I love rainbows");

    const notDowngraded = mergeInterests(
      upgraded,
      [{ label: "rainbows", how: "menu" }],
      { sessionId: sessionB, at: sep4 },
    );
    expect(notDowngraded[0].how).toBe("said");
  });

  test("keeps a past interest past while recording recurrence", () => {
    const merged = mergeInterests(
      [interest({ state: "past" })],
      [{ label: "rainbows", how: "said" }],
      { sessionId: sessionB, at: sep4 },
    );
    expect(merged[0].state).toBe("past");
    expect(merged[0].dates).toEqual([sep3, sep4]);
  });

  test("caps at 40 by dropping oldest menu rows before other evidence", () => {
    const existing = Array.from({ length: 40 }, (_, index) =>
      interest({
        label: index === 0 ? "old menu" : `said ${index}`,
        how: index === 0 ? "menu" : "said",
        dates: [sep3 + index],
      }),
    );
    const merged = mergeInterests(
      existing,
      [{ label: "new teacher-worthy topic", how: "picked" }],
      { sessionId: sessionB, at: sep4 },
    );
    expect(merged).toHaveLength(40);
    expect(merged.some((row) => row.label === "old menu")).toBe(false);
    expect(merged.some((row) => row.label === "said 1")).toBe(true);
  });

  test("is idempotent for the same incoming session and timestamp", () => {
    const once = mergeInterests(
      undefined,
      [{ label: "rainbows", how: "said", words: "I love rainbows" }],
      { sessionId: sessionA, at: sep3 },
    );
    expect(
      mergeInterests(
        once,
        [{ label: "rainbows", how: "said", words: "I love rainbows" }],
        { sessionId: sessionA, at: sep3 },
      ),
    ).toEqual(once);
  });
});

describe("renderInterestsForPrompt", () => {
  const mixed = [
    interest({ words: "I always see rainbows…" }),
    interest({ label: "tardigrades", how: "menu" }),
    interest({ label: "Japanese", how: "picked" }),
    interest({ label: "volcanoes", how: "teacher", words: "child sentence on a teacher row" }),
    interest({ label: "kites", how: "teacher", state: "past" }),
  ];

  test("parent rendering shows only active teacher-added labels, never the child's words", () => {
    const rendered = renderInterestsForPrompt(mixed, "parent");
    expect(rendered).toContain(PARENT_INTERESTS_LEGEND);
    expect(rendered).toContain("- volcanoes");
    for (const hidden of [
      "rainbows",
      "I always see rainbows",
      "Japanese",
      "tardigrades",
      "kites",
      "child sentence",
      "Sep",
      String(sessionA),
    ]) {
      expect(rendered).not.toContain(hidden);
    }
  });

  test("parent rendering is empty when no teacher has shared anything", () => {
    expect(
      renderInterestsForPrompt(
        [interest({ words: "I always see rainbows…" }), interest({ label: "Japanese", how: "picked" })],
        "parent",
      ),
    ).toBe("");
  });

  test("self rendering keeps what the scholar said or chose, minus menu rows and dates", () => {
    const rendered = renderInterestsForPrompt(mixed, "self");
    expect(rendered).toContain(
      '- rainbows — in their own words: "I always see rainbows…"',
    );
    expect(rendered).toContain("- Japanese — they chose this themselves");
    expect(rendered).toContain("- volcanoes — their teacher noted this");
    expect(rendered).not.toContain("tardigrades");
    expect(rendered).not.toContain("Sep");
    expect(rendered).not.toContain(String(sessionA));
  });
});

describe("parentVisibleInterests", () => {
  test("keeps active teacher-added rows as bare labels", () => {
    expect(
      parentVisibleInterests([
        interest({ words: "I always see rainbows…" }),
        interest({ label: "Japanese", how: "picked" }),
        interest({ label: "tardigrades", how: "menu" }),
        interest({ label: "volcanoes", how: "teacher", words: "child sentence" }),
        interest({ label: "kites", how: "teacher", state: "past" }),
      ]),
    ).toEqual([{ label: "volcanoes" }]);
  });
});

describe("interestAudienceForRole", () => {
  test("teachers and admins read everything; a scholar or lifelong learner reads their own; everyone else gets the parent view", () => {
    expect(interestAudienceForRole("teacher")).toBe("teacher");
    expect(interestAudienceForRole("school_admin")).toBe("teacher");
    expect(interestAudienceForRole("platform_admin")).toBe("teacher");
    expect(interestAudienceForRole("scholar")).toBe("self");
    expect(interestAudienceForRole("lifelong_learner")).toBe("self");
    expect(interestAudienceForRole("parent")).toBe("parent");
    expect(interestAudienceForRole("not_a_role")).toBe("parent");
    expect(interestAudienceForRole(undefined)).toBe("parent");
  });
});
