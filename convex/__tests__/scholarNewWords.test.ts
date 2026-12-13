import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { newWordsForScholar, recentNewWordsForScholar } from "../scholarNewWords";
import {
  seedScholarInInstitution,
  seedStaffWithMembership,
  seedTestInstitution,
} from "./institutionTestHelpers";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const DAY_MS = 24 * 60 * 60 * 1000;

type T = ReturnType<typeof convexTest>;

async function seedUser(t: T, role = "scholar", overrides: { name?: string; username?: string } = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("users", {
      name: overrides.name ?? `Test ${role}`,
      username: overrides.username ?? `test${role}`,
      role,
    } as never),
  );
}

async function seedSession(t: T, userId: Id<"users">) {
  return await t.run(async (ctx) =>
    ctx.db.insert("sessions", { userId, title: "Pond study", isArchived: false }),
  );
}

async function say(
  t: T,
  sessionId: Id<"sessions">,
  content: string,
  extra: {
    role?: "user" | "assistant";
    inputModality?: "typed" | "spoken" | "app";
    readAloudOf?: string;
    byStaff?: boolean;
    flagged?: boolean;
    notebookNote?: boolean;
    // Stamp the session's lastMessageAt at this instant instead of now.
    sessionStampAt?: number;
  } = {},
) {
  await t.run(async (ctx) => {
    await ctx.db.insert("messages", {
      sessionId,
      role: extra.role ?? "user",
      content,
      flagged: extra.flagged ?? false,
      ...(extra.inputModality ? { inputModality: extra.inputModality } : {}),
      ...(extra.readAloudOf ? { readAloudOf: extra.readAloudOf } : {}),
      ...(extra.byStaff ? { byStaff: true } : {}),
      ...(extra.notebookNote ? { notebookEntry: { kind: "note" as const, text: content } } : {}),
    });
    await ctx.db.patch(sessionId, { lastMessageAt: extra.sessionStampAt ?? Date.now() });
  });
}

async function withUser(t: T, userId: Id<"users">) {
  const sessionId = await t.run(async (ctx) =>
    ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 3_600_000 }),
  );
  return t.withIdentity({ subject: `${userId}|${sessionId}`, issuer: "https://convex.dev" });
}

// Read through the newest message so far. convex-test stamps creation times
// strictly increasing, so anything inserted after this call lands past the
// cursor, which a wall-clock bound cannot promise within one millisecond.
async function ingest(t: T, scholarId: Id<"users">) {
  const throughMs = await t.run(async (ctx) => {
    const messages = await ctx.db.query("messages").collect();
    return Math.max(0, ...messages.map((m) => m._creationTime));
  });
  return await t.action(internal.scholarNewWords.ingestScholar, { scholarId, throughMs });
}

async function storedWords(t: T, scholarId: Id<"users">) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("scholarNewWords").collect()).filter((row) => row.scholarId === scholarId),
  );
}

describe("ingestScholar", () => {
  test("reads only the scholar's own turns, spoken ones included", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const sessionId = await seedSession(t, scholarId);

    await say(t, sessionId, "<start>");
    await say(t, sessionId, "The herbivore ate the leaves by the pond.");
    await say(t, sessionId, "A frog is a vertebrate, right?", { inputModality: "spoken" });
    await say(t, sessionId, "Foreshadow means a hint about later.", { role: "assistant" });
    await say(t, sessionId, "The nitrates fed the algae.", { readAloudOf: "The nitrates fed the algae." });
    await say(t, sessionId, "pollinate", { inputModality: "app" });
    await say(t, sessionId, "Watch the aeration bubbles.", { byStaff: true });
    await say(t, sessionId, "I clicked the button and we were cheering.");
    await say(t, sessionId, "[Notebook] The tadpoles metamorphose.", { notebookNote: true });
    await say(t, sessionId, "The carnivore was flagged.", { flagged: true });

    await ingest(t, scholarId);
    const words = (await storedWords(t, scholarId)).map((row) => row.word).sort();
    expect(words).toEqual(["herbivore", "vertebrate"]);

    const herbivore = (await storedWords(t, scholarId)).find((row) => row.word === "herbivore");
    expect(herbivore?.sentence).toBe("The herbivore ate the leaves by the pond.");
    expect(herbivore?.sessionId).toBe(sessionId);

    const state = await t.run(async (ctx) =>
      ctx.runQuery(internal.scholarNewWords.getIngestState, { scholarId }),
    );
    expect(state?.firstWritingAt).toBeTypeOf("number");
  });

  test("is idempotent and incremental, keeping the first use", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const otherScholar = await seedUser(t, "scholar", { username: "otherscholar" });
    const sessionId = await seedSession(t, scholarId);
    await seedSession(t, otherScholar);

    await say(t, sessionId, "The herbivore was slow.");
    await ingest(t, scholarId);
    const first = await storedWords(t, scholarId);
    expect(first).toHaveLength(1);

    await ingest(t, scholarId);
    expect(await storedWords(t, scholarId)).toEqual(first);

    // A full re-read (as after a lost cursor) adds nothing.
    await t.run(async (ctx) => {
      const row = await ctx.db.query("scholarNewWordsIngest").first();
      if (row) await ctx.db.delete(row._id);
    });
    expect((await ingest(t, scholarId)).inserted).toBe(0);
    expect(await storedWords(t, scholarId)).toEqual(first);

    const secondSession = await seedSession(t, scholarId);
    await say(t, secondSession, "Another herbivore. Bugs scurry and pollinate the flowers.");
    const result = await ingest(t, scholarId);
    expect(result.inserted).toBe(2);

    const after = await storedWords(t, scholarId);
    expect(after.map((row) => row.word).sort()).toEqual(["herbivore", "pollinate", "scurry"]);
    const herbivore = after.find((row) => row.word === "herbivore");
    expect(herbivore).toEqual(first[0]);
    expect(await storedWords(t, otherScholar)).toEqual([]);
  });

  test("reads a session longer than one batch", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const sessionId = await seedSession(t, scholarId);
    for (let i = 0; i < 105; i++) await say(t, sessionId, `ok ${i}`);
    await say(t, sessionId, "Bees pollinate.");
    await ingest(t, scholarId);
    expect((await storedWords(t, scholarId)).map((row) => row.word)).toEqual(["pollinate"]);
  });

  test("never stores a blocked word", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const sessionId = await seedSession(t, scholarId);
    await say(t, sessionId, "That bastard herbivore is bitching about the pond.");
    await ingest(t, scholarId);
    expect((await storedWords(t, scholarId)).map((row) => row.word)).toEqual(["herbivore"]);
  });

  test("a session stamped just before its newest message is not missed", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const sessionId = await seedSession(t, scholarId);
    await say(t, sessionId, "The herbivore was slow.");
    await ingest(t, scholarId);
    // The new message lands after the cursor, but its session's lastMessageAt
    // was stamped a moment earlier, at the cursor itself; the look-back still
    // finds the session.
    const state = await t.run(async (ctx) =>
      ctx.runQuery(internal.scholarNewWords.getIngestState, { scholarId }),
    );
    await say(t, sessionId, "Bees pollinate.", { sessionStampAt: state!.ingestedThrough });
    await ingest(t, scholarId);
    expect((await storedWords(t, scholarId)).map((row) => row.word).sort()).toEqual([
      "herbivore",
      "pollinate",
    ]);
  });

  test("one failing message is logged by id and skipped; the rest land and the cursor moves", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const sessionId = await seedSession(t, scholarId);
    // Two rows for one word make the by_scholar_word `.unique()` throw.
    await t.run(async (ctx) => {
      for (let i = 0; i < 2; i++) {
        await ctx.db.insert("scholarNewWords", {
          scholarId,
          word: "herbivore",
          tier: "uncommon",
          firstUsedAt: 1,
          sentence: "Old row.",
          sessionId,
        });
      }
    });
    await say(t, sessionId, "The herbivore was slow.");
    await say(t, sessionId, "Bees pollinate.");

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await ingest(t, scholarId);
      expect(result.finished).toBe(true);
      expect(errors).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(errors.mock.calls[0]);
      expect(logged).toContain(scholarId);
      expect(logged).not.toContain("herbivore");
    } finally {
      errors.mockRestore();
    }
    expect((await storedWords(t, scholarId)).map((row) => row.word)).toContain("pollinate");
    const state = await t.run(async (ctx) =>
      ctx.runQuery(internal.scholarNewWords.getIngestState, { scholarId }),
    );
    expect(state?.ingestedThrough).toBeTypeOf("number");
  });

  test("skips a message an adult typed in the scholar's session", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t, "scholar", { name: "Hoku Makani", username: "hoku" });
    const sessionId = await seedSession(t, scholarId);
    await say(t, sessionId, "Jordan here. Explain how a herbivore digests grass.");
    await say(t, sessionId, "hoku needs a harder vertebrate question");
    await say(t, sessionId, "My name is Hoku and bees pollinate flowers.");
    await say(t, sessionId, "Tell the students more about the aeration problem.");
    await ingest(t, scholarId);
    expect((await storedWords(t, scholarId)).map((row) => row.word).sort()).toEqual(["aeration", "pollinate"]);
  });

  test("marks a word first used in a dictated turn as spoken", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const sessionId = await seedSession(t, scholarId);
    await say(t, sessionId, "A frog is a vertebrate, right?", { inputModality: "spoken" });
    await say(t, sessionId, "The herbivore ate the leaves.", { inputModality: "typed" });
    await say(t, sessionId, "The nitrates fed the algae.");
    // The iPad keyboard's own dictation arrives marked typed, with doubled spaces.
    await say(t, sessionId, "and the bees  pollinate  the flowers", { inputModality: "typed" });
    await ingest(t, scholarId);
    const spokenByWord = Object.fromEntries(
      (await storedWords(t, scholarId)).map((row) => [row.word, row.spoken]),
    );
    expect(spokenByWord).toEqual({
      vertebrate: true,
      herbivore: undefined,
      nitrates: undefined,
      pollinate: true,
    });
  });

  test("an earlier use that replaces the first use carries its own spoken flag", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    // Sessions are read in creation order, so the later session's earlier
    // messages are met second and replace the first-use rows.
    const readFirst = await seedSession(t, scholarId);
    const readSecond = await seedSession(t, scholarId);
    await say(t, readSecond, "The herbivore ate the leaves.");
    await say(t, readSecond, "A frog is a vertebrate, right?", { inputModality: "spoken" });
    await say(t, readFirst, "Another herbivore came by.", { inputModality: "spoken" });
    await say(t, readFirst, "That vertebrate hopped away.");
    await ingest(t, scholarId);
    const rows = await storedWords(t, scholarId);
    const herbivore = rows.find((row) => row.word === "herbivore");
    const vertebrate = rows.find((row) => row.word === "vertebrate");
    expect(herbivore?.sessionId).toBe(readSecond);
    expect(herbivore?.spoken).toBeUndefined();
    expect(vertebrate?.sessionId).toBe(readSecond);
    expect(vertebrate?.spoken).toBe(true);
  });

  test("the fan-out schedules every scholar", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    await seedUser(t, "teacher");
    await t.run(async (ctx) => ctx.runMutation(internal.scholarNewWords.ingestAllScholars, {}));
    const scheduled = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].args[0]).toEqual({ scholarId });
  });
});

describe("newWordsForScholar", () => {
  const now = Date.UTC(2026, 10, 20, 20);
  const termStart = Date.UTC(2026, 7, 15);

  async function seedRecord(
    t: T,
    scholarId: Id<"users">,
    firstWritingAt: number,
    words: { word: string; at: number; tier?: "uncommon" | "rare"; sentence?: string }[],
  ) {
    const sessionId = await seedSession(t, scholarId);
    await t.run(async (ctx) => {
      await ctx.db.insert("scholarNewWordsIngest", {
        scholarId,
        ingestedThrough: now,
        firstWritingAt,
      });
      for (const w of words) {
        await ctx.db.insert("scholarNewWords", {
          scholarId,
          word: w.word,
          tier: w.tier ?? "uncommon",
          firstUsedAt: w.at,
          sentence: w.sentence ?? `We saw a ${w.word} today.`,
          sessionId,
        });
      }
    });
  }

  test("null without an ingest row", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const result = await t.run(async (ctx) =>
      newWordsForScholar(ctx.db, scholarId, { windowStartMs: termStart, nowMs: now }),
    );
    expect(result).toBeNull();
  });

  test("null while the first four weeks are still the baseline", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const words = Array.from({ length: 8 }, (_, i) => ({ word: `wordy${i}`, at: now - i * DAY_MS }));
    await seedRecord(t, scholarId, now - 10 * DAY_MS, words);
    const result = await t.run(async (ctx) =>
      newWordsForScholar(ctx.db, scholarId, { windowStartMs: termStart, nowMs: now }),
    );
    expect(result).toBeNull();
  });

  test("excludes words from before the baseline and null for a thin record", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const firstWritingAt = termStart - 60 * DAY_MS;
    await seedRecord(t, scholarId, firstWritingAt, [
      { word: "herbivore", at: termStart - DAY_MS },
      { word: "scurry", at: termStart + DAY_MS },
      { word: "pollinate", at: termStart + 2 * DAY_MS },
      { word: "aeration", at: termStart + 3 * DAY_MS },
      { word: "nitrates", at: termStart + 4 * DAY_MS },
    ]);
    const result = await t.run(async (ctx) =>
      newWordsForScholar(ctx.db, scholarId, { windowStartMs: termStart, nowMs: now }),
    );
    expect(result).toBeNull();
  });

  test("counts everything after the baseline but returns at most 3 + 6", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const firstWritingAt = termStart - 10 * DAY_MS; // baseline ends 18 days into term
    const baselineEnd = firstWritingAt + 28 * DAY_MS;
    const words: { word: string; at: number; tier?: "uncommon" | "rare" }[] = Array.from({ length: 20 }, (_, i) => ({
      word: `word${String.fromCharCode(97 + i)}`,
      at: baselineEnd + i * DAY_MS,
    }));
    words.push({ word: "foreshadow", at: baselineEnd - DAY_MS });
    words.push({ word: "vertebrate", at: baselineEnd + 2 * DAY_MS + 60_000, tier: "rare" });
    await seedRecord(t, scholarId, firstWritingAt, words);

    const result = await t.run(async (ctx) =>
      newWordsForScholar(ctx.db, scholarId, { windowStartMs: termStart, nowMs: now }),
    );
    expect(result).not.toBeNull();
    expect(result!.sinceMs).toBe(baselineEnd);
    expect(result!.count).toBe(21);
    expect(result!.featured).toHaveLength(3);
    expect(result!.featured[0].word).toBe("vertebrate");
    expect(result!.featured[0].sentence).toBe("We saw a vertebrate today.");
    expect(result!.more).toHaveLength(6);
    expect(result!.featured.map((f) => f.word)).toEqual(["vertebrate", "wordt", "words"]);
    expect(result!.more[0]).toBe("wordr");
    const shown = [...result!.featured.map((f) => f.word), ...result!.more];
    expect(shown).not.toContain("foreshadow");
    expect(new Set(shown).size).toBe(shown.length);

    const recent = await t.run(async (ctx) =>
      recentNewWordsForScholar(ctx.db, scholarId, { windowStartMs: termStart, nowMs: now, limit: 4 }),
    );
    expect(recent.map((row) => row.word)).toEqual(["wordt", "words", "wordr", "wordq"]);
  });

  test("the teacher read ignores the baseline and the minimum", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    // Two words, both inside the scholar's first four weeks.
    await seedRecord(t, scholarId, now - 10 * DAY_MS, [
      { word: "herbivore", at: now - 9 * DAY_MS },
      { word: "pollinate", at: now - 2 * DAY_MS },
      { word: "scurry", at: termStart - DAY_MS }, // before the window
    ]);
    const recent = await t.run(async (ctx) =>
      recentNewWordsForScholar(ctx.db, scholarId, { windowStartMs: termStart, nowMs: now, limit: 8 }),
    );
    expect(recent.map((row) => row.word)).toEqual(["pollinate", "herbivore"]);
    const parent = await t.run(async (ctx) =>
      newWordsForScholar(ctx.db, scholarId, { windowStartMs: termStart, nowMs: now }),
    );
    expect(parent).toBeNull();
  });
});

describe("parents.childReadingWriting", () => {
  async function seedReadingRecord(t: T, scholarId: Id<"users">) {
    const sessionId = await seedSession(t, scholarId);
    const now = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.insert("scholarNewWordsIngest", {
        scholarId,
        ingestedThrough: now,
        firstWritingAt: now - 100 * DAY_MS,
      });
      const words = ["herbivore", "pollinate", "vertebrate", "aeration", "nitrates", "scurry"];
      for (const [i, word] of words.entries()) {
        await ctx.db.insert("scholarNewWords", {
          scholarId,
          word,
          tier: "uncommon",
          firstUsedAt: now - (60 - i) * DAY_MS,
          sentence: `We talked about the ${word} by the pond.`,
          sessionId,
          ...(word === "vertebrate" ? { spoken: true } : {}),
        });
      }
    });
  }

  test("a guardian and same-school staff previewing both get words and dates with no sentence; another school is refused", async () => {
    const t = convexTest(schema, modules);
    const institutionId = await seedTestInstitution(t);
    const scholarId = await seedScholarInInstitution(t, { institutionId, name: "Hoku Makani", username: "hoku" });
    await seedReadingRecord(t, scholarId);
    const admin = await t.run(async (ctx) =>
      ctx.db.insert("users", { name: "A", username: "admin", role: "platform_admin" }),
    );
    const asAdmin = await withUser(t, admin);
    const { parentId } = await asAdmin.mutation(api.parents.createParent, {
      name: "Lehua Torres",
      email: "lehua@example.com",
      scholarIds: [scholarId],
    });

    // No open reporting period: the read falls back to the last 120 days and
    // names no term start.
    const asParent = await withUser(t, parentId);
    const forParent = await asParent.query(api.parents.childReadingWriting, { scholarId });
    expect(forParent.windowStartsDay).toBeNull();
    expect(forParent.newWords).not.toBeNull();
    expect(forParent.newWords!.featured.length).toBeGreaterThan(0);
    // vertebrate (the longest) leads, and it was dictated.
    expect(forParent.newWords!.featured.map((f) => [f.word, f.spoken])).toEqual([
      ["vertebrate", true],
      ["pollinate", false],
      ["herbivore", false],
    ]);
    for (const f of forParent.newWords!.featured) {
      expect(f).not.toHaveProperty("sentence");
      expect(f).not.toHaveProperty("firstUsedAt");
      expect(f.firstUsedDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }

    const teacher = await seedStaffWithMembership(t, { institutionId, name: "Avery Stone", username: "avery" });
    const asTeacher = await withUser(t, teacher);
    const preview = await asTeacher.query(api.parents.childReadingWriting, { scholarId });
    expect(preview.newWords!.featured.map((f) => f.spoken)).toEqual([true, false, false]);
    for (const f of preview.newWords!.featured) {
      expect(f).not.toHaveProperty("sentence");
    }

    const outsider = await seedStaffWithMembership(t, {
      institutionId: await seedTestInstitution(t, { slug: "other-school" }),
      name: "Sloane Kahale",
      username: "sloane",
    });
    const asOutsider = await withUser(t, outsider);
    await expect(
      asOutsider.query(api.parents.childReadingWriting, { scholarId }),
    ).rejects.toThrow(/not a guardian/i);
  });
});

describe("rebuildAll", () => {
  test("empties both tables, then rebuilds the record from messages; safe to run twice", async () => {
    const t = convexTest(schema, modules);
    const scholarId = await seedUser(t);
    const otherScholar = await seedUser(t, "scholar", { username: "otherscholar" });
    const sessionId = await seedSession(t, scholarId);
    await say(t, sessionId, "The herbivore ate the leaves.");
    await say(t, sessionId, "Bees pollinate.", { inputModality: "spoken" });
    // Rows written under an older rule, for both scholars, and their cursors.
    await t.run(async (ctx) => {
      for (const id of [scholarId, otherScholar]) {
        for (const word of ["stalewords", "outdated"]) {
          await ctx.db.insert("scholarNewWords", {
            scholarId: id,
            word,
            tier: "uncommon",
            firstUsedAt: 1,
            sentence: "An old row.",
            sessionId,
          });
        }
        await ctx.db.insert("scholarNewWordsIngest", { scholarId: id, ingestedThrough: Date.now(), firstWritingAt: 1 });
      }
    });

    // The fan-out reads up to a minute before "now"; move the clock past the
    // seeded messages so the rebuilt ingest reaches them.
    vi.useFakeTimers({ now: Date.now() + 10 * 60 * 1000 });
    try {
      await t.run(async (ctx) => ctx.runMutation(internal.scholarNewWords.rebuildAll, {}));
      await t.run(async (ctx) => ctx.runMutation(internal.scholarNewWords.rebuildAll, {}));
      await t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }

    const rows = await t.run(async (ctx) => ctx.db.query("scholarNewWords").collect());
    expect(rows.map((row) => [row.word, row.spoken === true]).sort()).toEqual([
      ["herbivore", false],
      ["pollinate", true],
    ]);
    expect(rows.every((row) => row.scholarId === scholarId)).toBe(true);
    const cursors = await t.run(async (ctx) => ctx.db.query("scholarNewWordsIngest").collect());
    const mine = cursors.filter((row) => row.scholarId === scholarId);
    expect(mine).toHaveLength(1);
    expect(mine[0].firstWritingAt).toBeGreaterThan(1);
  });
});
