// The "Based on N pieces" links on a teacher's competency read: a writing box
// links to its session (stored at scoring time, or resolved from the artifact
// on an older row), a scan to the scholar's Portfolio, a deleted source to
// nothing, and another school's teacher still gets nothing. Every person is
// made up (the makeWorld cast).

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { makeSession, makeWorld, type WorldScholar } from "./factories/world";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const _make = () => convexTest(schema, modules);
type T = ReturnType<typeof _make>;

const SENTENCE = "The sea turtle swam slowly across the warm blue lagoon at dawn.";
const essay = Array.from({ length: 7 }, () => SENTENCE).join(" ");

async function seedWritingBox(t: T, scholar: WorldScholar, title: string) {
  const sessionId = await makeSession(t, scholar, { title, lastMessageAt: Date.now() });
  const artifactId = await t.run((ctx) =>
    ctx.db.insert("artifacts", { sessionId, title, content: essay, lastEditedBy: "scholar", type: "text" }),
  );
  return { sessionId, artifactId };
}

async function seedScan(t: T, scholar: WorldScholar, title: string) {
  return await t.run((ctx) =>
    ctx.db.insert("portfolioItems", {
      scholarId: scholar.id,
      title,
      source: "upload",
      matchStatus: "unmatched",
      assignmentStatus: "none",
      processingStatus: "ready",
    }),
  );
}

type Piece = {
  kind: "writing" | "scan" | "submitted" | "answers";
  refId: string;
  sessionId?: Id<"sessions">;
  title: string;
  date: number;
};

async function recordIdeas(t: T, scholarId: Id<"users">, pieces: Piece[]) {
  await t.run((ctx) =>
    ctx.runMutation(internal.competencyScores.recordPass, {
      scholarId,
      framework: "humanities",
      frameworkVersion: 1,
      evidenceHash: "h",
      scoredAt: Date.now(),
      rows: [
        {
          competency: "ideas",
          status: "level",
          level: 4,
          strengths: [],
          weaknesses: [],
          notElicited: [],
          pieces,
          model: "claude-test",
        },
      ],
    }),
  );
}

describe("competency piece links", () => {
  test("session for a writing box, portfolio for a scan, null when the source is gone", async () => {
    const t = _make();
    const world = await makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];

    const fresh = await seedWritingBox(t, scholar, "Explorer's journal");
    const older = await seedWritingBox(t, scholar, "Tide pools");
    const itemId = await seedScan(t, scholar, "Exit ticket");
    const goneItemId = await seedScan(t, scholar, "Lost page");
    await t.run((ctx) => ctx.db.delete(goneItemId));
    const goneSessionId = await makeSession(t, scholar, { title: "Deleted chat" });
    await t.run((ctx) => ctx.db.delete(goneSessionId));

    await recordIdeas(t, scholar.id, [
      // Scored after the change: the session id rides on the piece.
      { kind: "writing", refId: fresh.artifactId, sessionId: fresh.sessionId, title: "Explorer's journal", date: 1 },
      // Scored before it: resolved from the artifact.
      { kind: "writing", refId: older.artifactId, title: "Tide pools", date: 2 },
      { kind: "scan", refId: itemId, title: "Exit ticket", date: 3 },
      { kind: "scan", refId: goneItemId, title: "Lost page", date: 4 },
      { kind: "answers", refId: goneSessionId, title: "Deleted chat", date: 5 },
    ]);

    const read = await teacher.query(api.competencyScores.forScholar, {
      scholarId: scholar.id,
      framework: "humanities",
      asOfMs: 0,
    });
    const ideas = read.rows.find((r) => r.competency === "ideas")!;
    const link = (title: string) => ideas.pieces.find((p) => p.title === title)?.link;
    expect(link("Explorer's journal")).toEqual({ type: "session", sessionId: fresh.sessionId });
    expect(link("Tide pools")).toEqual({ type: "session", sessionId: older.sessionId });
    expect(link("Exit ticket")).toEqual({ type: "portfolio", itemId });
    expect(link("Lost page")).toBeNull();
    expect(link("Deleted chat")).toBeNull();
    expect(read.scholarId).toBe(scholar.id);
    expect(typeof read.scholarSlug).toBe("string");
  });

  test("a session that isn't this scholar's never links", async () => {
    const t = _make();
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const [scholar, other] = world.schools[0].scholars;
    const theirs = await seedWritingBox(t, other, "Someone else's");
    await recordIdeas(t, scholar.id, [
      { kind: "writing", refId: theirs.artifactId, sessionId: theirs.sessionId, title: "Someone else's", date: 1 },
    ]);
    const read = await teacher.query(api.competencyScores.forScholar, {
      scholarId: scholar.id,
      framework: "humanities",
      asOfMs: 0,
    });
    expect(read.rows.find((r) => r.competency === "ideas")!.pieces[0].link).toBeNull();
  });

  test("another school's teacher is still refused", async () => {
    const t = _make();
    const world = await makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false });
    const foreign = await world.as.staffOf(world.schools[1]);
    const scholar = world.schools[0].scholars[0];
    const box = await seedWritingBox(t, scholar, "Explorer's journal");
    await recordIdeas(t, scholar.id, [
      { kind: "writing", refId: box.artifactId, sessionId: box.sessionId, title: "Explorer's journal", date: 1 },
    ]);
    await expect(
      foreign.query(api.competencyScores.forScholar, { scholarId: scholar.id, framework: "humanities", asOfMs: 0 }),
    ).rejects.toThrow();
  });

  test("the gatherer puts the session id on a writing box", async () => {
    const t = _make();
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const scholar = world.schools[0].scholars[0];
    const box = await seedWritingBox(t, scholar, "Explorer's journal");
    const gathered = await t.query(internal.competencyEvidence.gather, { scholarId: scholar.id, nowMs: Date.now() });
    expect(gathered?.pieces.find((p) => p.kind === "writing")).toMatchObject({
      refId: box.artifactId,
      sessionId: box.sessionId,
    });
  });
});
