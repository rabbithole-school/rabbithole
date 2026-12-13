// The world-shape app contract (activities.buildContract with a world): its
// write rules, the one resolver every reader uses, no generated mission
// criteria, duplication, and a scholar's hand-in. The mission shape must read
// and steer exactly as before; promptGoldens.test.ts holds its bytes.
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  contractGetsMissionCriteria,
  contractTruths,
  isWorldContract,
  missionForReaders,
  normalizeBuildContract,
  resolveBuildContract,
  type BuildContract,
} from "../lib/buildContract";
import { defaultAppDeliverable, isMissionAppActivity } from "../lib/appActivity";
import { duplicateActivityDesign } from "../lib/curriculumDuplication";
import { resolveSessionMission } from "../lib/mission";
import { buildVibecodeSection } from "../prompts";
import { learningContractLines } from "../scholarBuiltApps";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

// Fictional throughout.
const WORLD: BuildContract = {
  world: "A pond with fish, algae and one pump",
  invariants: ["Oxygen falls as the algae grows", "Fish slow down when oxygen is low"],
  freedoms: [],
  question: "What keeps a pond alive?",
  limits: ["No fishing rods", "Not gamified"],
};

const MISSION: BuildContract = {
  invariants: ["Heavier carts speed up less under the same push"],
  freedoms: ["The cart's look"],
  gate: "Understand pushing carts",
};

const app = { kind: "online", appActivity: true } as const;

describe("normalizeBuildContract: the world shape", () => {
  test("trims and stores a world, its truths, question and limits", () => {
    expect(
      normalizeBuildContract({
        world: "  A pond  ",
        invariants: [" Oxygen falls as algae grows ", ""],
        freedoms: [" "],
        question: " What keeps a pond alive? ",
        limits: [" No fishing rods ", ""],
      }),
    ).toEqual({
      world: "A pond",
      invariants: ["Oxygen falls as algae grows"],
      freedoms: [],
      question: "What keeps a pond alive?",
      limits: ["No fishing rods"],
    });
  });

  test("limits may be absent", () => {
    const { limits: _limits, ...noLimits } = WORLD;
    expect(normalizeBuildContract(noLimits).limits).toEqual([]);
  });

  test.each<[string, Partial<BuildContract>, RegExp]>([
    ["no truth", { invariants: [] }, /1–3 things that stay real \(got 0\)/],
    ["four truths", { invariants: ["a", "b", "c", "d"] }, /1–3 things that stay real \(got 4\)/],
    ["a long truth", { invariants: ["x".repeat(241)] }, /240 characters/],
    ["no question", { question: "  " }, /one question scholars see/],
    ["a long question", { question: "q".repeat(91) }, /90 characters/],
    ["a long world", { world: "w".repeat(81) }, /80 characters/],
    ["six limits", { limits: ["1", "2", "3", "4", "5", "6"] }, /at most 5 limits/],
    ["a long limit", { limits: ["l".repeat(241)] }, /240 characters/],
    ["a scholar-owns list", { freedoms: ["The fish colours"] }, /no "scholar owns" list/],
    ["a mission line", { gate: "Understand ponds" }, /no mission line/],
  ])("refuses %s", (_name, patch, message) => {
    expect(() => normalizeBuildContract({ ...WORLD, ...patch })).toThrow(message);
  });

  test("refuses a world on a non-app activity", () => {
    expect(() =>
      normalizeBuildContract(WORLD, { appActivity: false }),
    ).toThrow(/only to an app activity/);
  });

  test("refuses a question or limits without a world", () => {
    expect(() =>
      normalizeBuildContract({ ...MISSION, question: "Why?" }),
    ).toThrow(/set the world too/);
    expect(() =>
      normalizeBuildContract({ ...MISSION, limits: ["No rods"] }),
    ).toThrow(/set the world too/);
    expect(() =>
      normalizeBuildContract({ ...MISSION, world: "  ", question: "Why?" }),
    ).toThrow(/set the world too/);
  });

  test("a mission-shape write is stored exactly as before", () => {
    expect(normalizeBuildContract(MISSION)).toEqual(MISSION);
    // Blank world-shape keys never reach a mission row.
    expect(
      normalizeBuildContract({ ...MISSION, world: "", question: "", limits: [" "] }),
    ).toEqual(MISSION);
    expect(() =>
      normalizeBuildContract({ invariants: [], freedoms: [] }),
    ).toThrow(/1–5 "must be true"/);
    expect(
      normalizeBuildContract({ invariants: [], freedoms: ["x"], gate: "g" }, { appActivity: false }),
    ).toEqual({ invariants: [], freedoms: ["x"], gate: "g" });
  });
});

describe("resolveBuildContract", () => {
  test("a world row resolves to the world shape", () => {
    const resolved = resolveBuildContract(WORLD);
    expect(resolved).toEqual({
      shape: "world",
      world: WORLD.world,
      staysReal: WORLD.invariants,
      question: WORLD.question,
      limits: WORLD.limits,
    });
    expect(contractTruths(resolved)).toEqual(WORLD.invariants);
    expect(isWorldContract(WORLD)).toBe(true);
  });

  test("a mission row resolves to the mission shape, trimmed", () => {
    const resolved = resolveBuildContract({
      invariants: [" A ", ""],
      freedoms: ["B "],
      gate: " ",
    });
    expect(resolved).toEqual({
      shape: "mission",
      missionLine: null,
      mustBeTrue: ["A"],
      scholarOwns: ["B"],
    });
    expect(contractTruths(resolved)).toEqual(["A"]);
    expect(resolveBuildContract(null)).toBeNull();
    expect(contractTruths(null)).toEqual([]);
  });

  test("missionForReaders adapts both shapes", () => {
    expect(missionForReaders(MISSION)).toEqual({
      mission: MISSION.gate,
      mustBeTrue: MISSION.invariants,
      scholarOwns: MISSION.freedoms,
    });
    expect(missionForReaders(WORLD)).toEqual({
      mission: null,
      mustBeTrue: WORLD.invariants,
      scholarOwns: [],
    });
  });

  test("the Apps page drawer carries the world's fields", () => {
    expect(learningContractLines(WORLD)).toEqual({
      shape: "world",
      mission: null,
      mustBeTrue: WORLD.invariants,
      scholarOwns: [],
      world: WORLD.world,
      question: WORLD.question,
      limits: WORLD.limits,
    });
    expect(learningContractLines(MISSION)).toMatchObject({
      shape: "mission",
      world: null,
      question: null,
      limits: [],
    });
  });

  test("resolveSessionMission carries world, question and limits", () => {
    const world = resolveSessionMission({}, { ...app, buildContract: WORLD }, null);
    expect(world).toMatchObject({
      source: "authored",
      gate: "",
      invariants: WORLD.invariants,
      freedoms: [],
      world: WORLD.world,
      question: WORLD.question,
      limits: WORLD.limits,
    });
    const mission = resolveSessionMission({}, { ...app, buildContract: MISSION }, null);
    expect(mission).toMatchObject({
      gate: MISSION.gate,
      invariants: MISSION.invariants,
      freedoms: MISSION.freedoms,
      world: null,
      question: null,
      limits: [],
    });
  });
});

describe("no generated mission criteria for a world", () => {
  test("the default deliverable has no rubric and the app is no mission app", () => {
    expect(contractGetsMissionCriteria(WORLD)).toBe(false);
    expect(contractGetsMissionCriteria(MISSION)).toBe(true);
    const deliverable = defaultAppDeliverable({ buildContract: WORLD });
    expect(deliverable).toEqual({
      kind: "artifact",
      prompt: "Build your app and try it out.",
      mode: "none",
      criteria: [],
    });
    expect(isMissionAppActivity({ ...app, buildContract: WORLD, deliverable })).toBe(false);
    // An auto rubric beside a world is a teacher's choice, never the mission default.
    expect(
      isMissionAppActivity({
        ...app,
        buildContract: WORLD,
        deliverable: { ...deliverable, mode: "auto" },
      }),
    ).toBe(false);
    expect(defaultAppDeliverable({ buildContract: MISSION }).mode).toBe("auto");
  });
});

describe("duplication", () => {
  test("a copy keeps the world, question and limits", () => {
    const source = {
      _id: "a1" as Id<"activities">,
      _creationTime: 0,
      title: "Pond",
      kind: "online",
      appActivity: true,
      order: 0,
      buildContract: WORLD,
      deliverable: defaultAppDeliverable({ buildContract: WORLD }),
    } as Doc<"activities">;
    const copy = duplicateActivityDesign(source, "l2" as Id<"lessons">, 0);
    expect(copy.buildContract).toEqual(WORLD);
    expect(copy.buildContract?.limits).not.toBe(WORLD.limits);
    expect(copy.deliverable?.mode).toBe("none");
    const mission = duplicateActivityDesign(
      { ...source, buildContract: MISSION, deliverable: defaultAppDeliverable({ buildContract: MISSION }) },
      "l2" as Id<"lessons">,
      0,
    );
    expect(mission.buildContract).toEqual(MISSION);
    expect(mission.deliverable?.mode).toBe("auto");
  });
});

describe("the builder prompt", () => {
  test("a world renders its world, truths, question and limits, and no mission vocabulary", () => {
    const prompt = buildVibecodeSection({ buildContract: WORLD });
    for (const line of [WORLD.world!, ...WORLD.invariants, WORLD.question!, ...WORLD.limits!]) {
      expect(prompt).toContain(line);
    }
    expect(prompt).toContain("THE WORLD (fixed;");
    expect(prompt).not.toContain("MISSION (the scholar sees this line");
    expect(prompt).not.toContain("Everything not listed under MUST BE TRUE");
  });
});

describe("a scholar hands in a world app", () => {
  async function asUser(t: ReturnType<typeof convexTest>, userId: Id<"users">) {
    const authSessionId = await t.run((ctx) =>
      ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 3_600_000 }),
    );
    return t.withIdentity({ subject: `${userId}|${authSessionId}`, issuer: "https://convex.dev" });
  }

  test("Send to teacher shows and a send records the hand-in", async () => {
    const t = convexTest(schema, modules);
    const { lessonId, scholarId } = await t.run(async (ctx) => {
      const teacherId = await ctx.db.insert("users", {
        name: "Test teacher", username: "test-world-teacher", role: "teacher",
      });
      const scholarId = await ctx.db.insert("users", {
        name: "Test scholar", username: "test-world-scholar", role: "scholar",
      });
      const unitId = await ctx.db.insert("units", { teacherId, title: "Ponds", isActive: true });
      const lessonId = await ctx.db.insert("lessons", { unitId, title: "Oxygen", order: 0 });
      return { lessonId, scholarId };
    });
    // The real activity writer: it validates the widened shape and picks the
    // default deliverable.
    const activityId = await t.mutation(internal.activities.createInternal, {
      lessonId, title: "Pond lab", kind: "online", appActivity: true, buildContract: WORLD,
    });
    const stored = await t.run((ctx) => ctx.db.get(activityId));
    expect(stored?.buildContract).toEqual(WORLD);
    expect(stored?.deliverable).toMatchObject({ kind: "artifact", mode: "none", criteria: [] });

    const { sessionId, artifactId } = await t.run(async (ctx) => {
      const sessionId = await ctx.db.insert("sessions", {
        userId: scholarId, activityId, title: "Pond lab", sessionMode: "vibecode",
        isArchived: false, lastMessageAt: Date.now(),
      });
      const artifactId = await ctx.db.insert("artifacts", {
        sessionId, title: "Pond app", type: "code",
        content: "<html><body>Pond</body></html>", lastEditedBy: "ai",
      });
      return { sessionId, artifactId };
    });
    const scholar = await asUser(t, scholarId);

    // What both builders read to show the hand-in button: the app IS the
    // deliverable (kind "artifact"). The BunnyPad's Send to teacher keys on
    // that kind alone (VibecodeScreen canSendToTeacher); web's
    // ArtifactDeliverableButton reads mode "none" as Finish and send.
    const publicActivity = await scholar.query(api.activities.getPublic, { id: activityId });
    expect(publicActivity?.deliverable).toMatchObject({ kind: "artifact", mode: "none" });
    expect(publicActivity?.missionApp).toBe(false);
    expect(JSON.stringify(publicActivity)).not.toContain(WORLD.invariants[0]);

    await scholar.mutation(api.deliverables.submit, {
      sessionId, activityId, artifactId, intent: "send",
    });
    const session = await t.run((ctx) => ctx.db.get(sessionId));
    expect(session?.activityCompletedAt).toBeDefined();
    const rows = await t.run((ctx) =>
      ctx.db.query("deliverables").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).collect(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ artifactId, lastAction: "send" });
  });

  test("switching an untouched mission default to a world drops the rubric", async () => {
    const t = convexTest(schema, modules);
    const lessonId = await t.run(async (ctx) => {
      const teacherId = await ctx.db.insert("users", {
        name: "Test teacher", username: "test-world-teacher-2", role: "teacher",
      });
      const unitId = await ctx.db.insert("units", { teacherId, title: "Carts", isActive: true });
      return await ctx.db.insert("lessons", { unitId, title: "Pushes", order: 0 });
    });
    const activityId = await t.mutation(internal.activities.createInternal, {
      lessonId, title: "Cart lab", kind: "online", appActivity: true, buildContract: MISSION,
    });
    expect((await t.run((ctx) => ctx.db.get(activityId)))?.deliverable?.mode).toBe("auto");
    await t.mutation(internal.activities.updateInternal, { id: activityId, buildContract: WORLD });
    const after = await t.run((ctx) => ctx.db.get(activityId));
    expect(after?.buildContract).toEqual(WORLD);
    expect(after?.deliverable?.mode).toBe("none");
  });
});
