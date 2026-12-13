import { describe, expect, test } from "vitest";
import { plannedReleaseArgs } from "./plannedRelease";

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60_000;

describe("plannedReleaseArgs", () => {
  test("homework keeps the due date the teacher already chose", () => {
    const dueAt = NOW + 3 * 24 * 60 * 60_000;
    expect(
      plannedReleaseArgs(
        { mode: "homework", endsAt: null, dueAt, scholarIds: null },
        NOW,
      ),
    ).toEqual({ mode: "homework", endsAt: undefined, dueAt, scholarIds: undefined });
  });

  test("per-scholar targeting survives the release", () => {
    const args = plannedReleaseArgs(
      { mode: "homework", endsAt: null, dueAt: NOW, scholarIds: ["a", "b"] },
      NOW,
    );
    expect(args.scholarIds).toEqual(["a", "b"]);
  });

  test("an empty target list is treated as untargeted, never as nobody", () => {
    const args = plannedReleaseArgs(
      { mode: "classFocus", endsAt: null, dueAt: null, scholarIds: [] },
      NOW,
    );
    expect(args.scholarIds).toBeUndefined();
  });

  test("a class-focus end that already elapsed is dropped without inventing one", () => {
    const args = plannedReleaseArgs(
      { mode: "classFocus", endsAt: NOW - 60_000, dueAt: null, scholarIds: null },
      NOW,
    );
    expect(args.endsAt).toBeUndefined();
  });

  test("an in-class window still ahead is re-read at release, not carried over", () => {
    // Planned for tomorrow's block and started today: the old end belongs to
    // tomorrow's class, so the server re-derives it from today's bell.
    const args = plannedReleaseArgs(
      { mode: "classFocus", endsAt: NOW + 26 * 60 * 60_000, dueAt: null, scholarIds: null, openUntilKind: false },
      NOW,
    );
    expect(args).toEqual({ mode: "classFocus", endsAt: undefined, dueAt: undefined, scholarIds: undefined });
  });

  test("a due date never leaks onto class focus, nor a window onto homework", () => {
    expect(
      plannedReleaseArgs(
        { mode: "classFocus", endsAt: null, dueAt: NOW, scholarIds: null },
        NOW,
      ).dueAt,
    ).toBeUndefined();
    expect(
      plannedReleaseArgs(
        { mode: "homework", endsAt: NOW + 60_000, dueAt: NOW, scholarIds: null },
        NOW,
      ).endsAt,
    ).toBeUndefined();
  });

  test("an open-until end still ahead is carried over (TRA-638)", () => {
    // Planned to show up at NOW, open until three days later.
    const endsAt = NOW + 3 * DAY;
    const args = plannedReleaseArgs(
      { mode: "classFocus", endsAt, dueAt: null, scholarIds: null, openUntilKind: true },
      NOW + 60_000,
    );
    expect(args.endsAt).toBe(endsAt);
    expect(args.openUntilKind).toBe(true);
  });

  test("a stored open-until finish released on its closing day keeps the close and says so (TRA-726)", () => {
    // Starts and closes the same day: only the stored finish says open-until.
    const endsAt = NOW + 60 * 60_000;
    const entry = { mode: "classFocus" as const, endsAt, dueAt: null, scholarIds: null };
    expect(plannedReleaseArgs(entry, NOW)).not.toHaveProperty("openUntilKind");
    expect(plannedReleaseArgs({ ...entry, openUntilKind: true }, NOW)).toMatchObject({
      endsAt, openUntilKind: true,
    });
  });

  test("an open-until end that already passed is dropped", () => {
    const args = plannedReleaseArgs(
      { mode: "classFocus", endsAt: NOW - DAY, dueAt: null, scholarIds: null, openUntilKind: true },
      NOW,
    );
    expect(args.endsAt).toBeUndefined();
  });
});
