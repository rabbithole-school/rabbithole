import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

// Why this file: the tutor prompt lists a scholar's mastery rows as "what this
// scholar has demonstrated" and tells the tutor not to re-teach them. The
// observer files a misconception under the concept the scholar got wrong, so a
// misconception row in that list said the scholar understood the thing they
// had just shown they didn't. The pure filter is pinned in
// sessionContextHelpers.test.ts; this pins that the stored row's evidence type
// reaches it through getSessionContext.

async function seedMastery(
  t: ReturnType<typeof convexTest>,
  scholarId: Id<"users">,
  sessionId: Id<"sessions">,
  row: { conceptLabel: string; evidenceType: string; masteryLevel: number },
) {
  await t.run(async (ctx) => {
    await ctx.db.insert("masteryObservations", {
      scholarId,
      domain: "Biology",
      observedAt: Date.now(),
      sessionId,
      transcriptExcerpt: "n/a",
      confidenceScore: 0.7,
      evidenceSummary: "n/a",
      attemptContext: "project",
      studentInitiated: false,
      isSuperseded: false,
      ...row,
    });
  });
}

describe("tutor mastery context", () => {
  test("a misconception the observer recorded is not listed as demonstrated", async () => {
    const t = convexTest(schema, modules);
    const { scholarId, sessionId } = await t.run(async (ctx) => {
      const scholarId = await ctx.db.insert("users", {
        name: "Hoku Makani",
        username: "hoku",
        role: "scholar",
      });
      const sessionId = await ctx.db.insert("sessions", {
        userId: scholarId,
        title: "Sorting living things",
        isArchived: false,
      });
      return { scholarId, sessionId };
    });
    await seedMastery(t, scholarId, sessionId, {
      conceptLabel: "Vertebrates have a backbone",
      evidenceType: "direct_demonstration",
      masteryLevel: 2.5,
    });
    await seedMastery(t, scholarId, sessionId, {
      conceptLabel: "Taxonomic ranks are nested",
      evidenceType: "misconception_signal",
      masteryLevel: 1,
    });

    const context = await t.query(internal.sessionHelpers.getSessionContext, {
      sessionId,
    });
    expect(context!.masteryContext?.map((m) => m.concept)).toEqual([
      "Vertebrates have a backbone",
    ]);
  });
});
