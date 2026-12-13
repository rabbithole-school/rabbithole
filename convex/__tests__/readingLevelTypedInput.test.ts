// TRA-495: the Flesch–Kincaid trend scores only what the scholar TYPED.
// Speech-to-text output reads like fluent adult prose, so a spoken turn must
// never reach it.
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";

import schema from "../schema";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { InputModality } from "../lib/inputModality";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const SPOKEN =
  "Photosynthesis is the process by which plants convert sunlight, water, and carbon dioxide into glucose and oxygen.";
const TYPED = "i think the moon is bigger then the sun becuase it looks big at nite";

async function setup(turns: Array<{ content: string; inputModality?: InputModality }>) {
  const t = convexTest(schema, modules);
  const { scholarId, adminId } = await t.run(async (ctx) => {
    const scholarId = await ctx.db.insert("users", {
      name: "Fern Example",
      username: "fern-example",
      role: "scholar",
    });
    const adminId = await ctx.db.insert("users", {
      name: "Test Admin",
      username: "test-admin",
      role: "platform_admin",
    });
    const sessionId = await ctx.db.insert("sessions", {
      userId: scholarId,
      title: "Reading level input test",
      isArchived: false,
      lastMessageAt: Date.now(),
    });
    for (const turn of turns) {
      await ctx.db.insert("messages", {
        sessionId,
        role: "user",
        content: turn.content,
        flagged: false,
        ...(turn.inputModality ? { inputModality: turn.inputModality } : {}),
      });
    }
    return { scholarId, adminId };
  });
  const authSessionId = await t.run(async (ctx) =>
    ctx.db.insert("authSessions", {
      userId: adminId,
      expirationTime: Date.now() + 60 * 60 * 1000,
    }),
  );
  const admin = t.withIdentity({
    subject: `${adminId}|${authSessionId}`,
    issuer: "https://convex.dev",
  });
  return { t, admin, scholarId: scholarId as Id<"users"> };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("typed-only writing measures (TRA-495)", () => {
  test("the Flesch–Kincaid trend scores typed turns only", async () => {
    // The trend drops turns stamped after its own `now`; a turn written in the
    // same millisecond as the read can carry a fractional _creationTime past it.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-01T18:00:00Z"));
    const { admin, scholarId } = await setup([
      { content: SPOKEN, inputModality: "spoken" },
      { content: TYPED, inputModality: "typed" },
    ]);
    vi.setSystemTime(new Date("2026-10-01T18:05:00Z"));

    const result = await admin.query(api.messages.getScholarReadingTrend, { scholarId });
    expect(result.availableMessageCount).toBe(1);
    expect(result.sampledMessageCount).toBe(1);
  });
});
