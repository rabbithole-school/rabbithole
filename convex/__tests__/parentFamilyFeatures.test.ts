import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FunctionReference } from "convex/server";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { prepareParentAideTurn } from "../lib/parentAideTurn";
import { makeScholarReadTools, parentMathOverall } from "../lib/scholarReadTools";
import { allowedScholarReadTools } from "../lib/scholarReadPolicy";
import { ROLES } from "../lib/roles";
import type { MathPortrait } from "../mathPortrait";
import { makeWorld, type World } from "./factories/world";
import { readScholarRecentDays, SELF_STARTED_SESSION_TITLE } from "../scholarRecentDays";

// What every family gets since the hidden family preview (`?v=3`) launched:
// the in-app parent aide has the school-day read and the Math page's level,
// pace and standards; the connector and other parent-role callers do not.
// The day read hands a parent summaries only.

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;

// Tuesday 2026-11-17, 11:00 in Honolulu (the default school time zone).
const TUESDAY_11AM = Date.UTC(2026, 10, 17, 21, 0);
const HOUR = 3_600_000;

beforeEach(() => {
  vi.useFakeTimers({ now: TUESDAY_11AM, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** An ActionCtx over convex-test, so the lib functions run unmodified. */
function actionCtx(t: T): ActionCtx {
  type Call = (...args: unknown[]) => Promise<unknown>;
  const run = t as unknown as { query: Call; mutation: Call; action: Call };
  return {
    runQuery: (ref: FunctionReference<"query", "internal">, args: never) =>
      t.run((c) => c.runQuery(ref, args)),
    runMutation: (...args: unknown[]) => run.mutation(...args),
    runAction: (...args: unknown[]) => run.action(...args),
  } as unknown as ActionCtx;
}

async function oneSchoolFamily(t: T): Promise<World> {
  return await makeWorld(t, { schools: 2, scholarsPerSchool: 1, parentsPerSchool: 1 });
}

// The aide's tool list includes toolsets with no `name`; only named tools count here.
const toolNames = (tools: readonly object[]) =>
  tools.flatMap((tool) => ("name" in tool && typeof tool.name === "string" ? [tool.name] : [])).sort();

describe("the in-app parent aide's tools", () => {
  test("web and text turns both get the school-day read, scoped to the parent's children", async () => {
    const t = newTest();
    const world = await oneSchoolFamily(t);
    const parent = world.schools[0].parents[0];
    const web = await prepareParentAideTurn(actionCtx(t), {
      parentUserId: parent.id,
      channel: { kind: "web" },
      emit: () => {},
    });
    const sms = await prepareParentAideTurn(actionCtx(t), {
      parentUserId: parent.id,
      channel: { kind: "sms" },
      emit: () => {},
    });
    expect(toolNames(web!.tools)).toContain("get_scholar_recent_days");
    expect(toolNames(sms!.tools)).toEqual(toolNames(web!.tools));
    expect([...web!.allowedScholarIds]).toEqual(parent.children.map((c) => c.id));
  });

  test("the policy adds the day read only for the guardian-scoped parent aide", () => {
    const parentConnector = allowedScholarReadTools(ROLES.PARENT);
    expect(parentConnector).not.toContain("get_scholar_recent_days");
    expect(allowedScholarReadTools(ROLES.PARENT, { guardianScopedParentAide: true })).toEqual(
      expect.arrayContaining([...parentConnector, "get_scholar_recent_days"]),
    );
    expect(allowedScholarReadTools(ROLES.SCHOLAR, { guardianScopedParentAide: true })).not.toContain(
      "get_scholar_recent_days",
    );
    expect(allowedScholarReadTools(ROLES.TEACHER)).toContain("get_scholar_recent_days");
  });

  test("a parent role alone, outside the guardian-scoped aide, never gets the day read", async () => {
    const t = newTest();
    const tools = await makeScholarReadTools(
      actionCtx(t),
      () => {},
      ROLES.PARENT,
      new Set(),
      "",
    );
    expect(tools.map((tool) => tool.name)).not.toContain("get_scholar_recent_days");
  });
});

/** Run the parent aide's day tool for one child name. */
async function runDayTool(t: T, allowed: Id<"users">[], scholarName: string) {
  const tools = await makeScholarReadTools(
    actionCtx(t),
    () => {},
    ROLES.PARENT,
    new Set(allowed),
    "",
    undefined,
    undefined,
    false,
    { guardianScopedParentAide: true },
  );
  const tool = tools.find((tt) => tt.name === "get_scholar_recent_days")!;
  return String(await tool.run({ scholarName } as never));
}

describe("get_scholar_recent_days for a parent", () => {
  async function seedDay(t: T, world: World) {
    const school = world.schools[0];
    const scholarId = school.scholars[0].id;
    const teacherId = school.teacher.id;
    return await t.run(async (ctx) => {
      const unitId = await ctx.db.insert("units", {
        teacherId,
        title: "Pond life",
        isActive: true,
        subject: "Science",
      });
      const lessonId = await ctx.db.insert("lessons", { unitId, title: "Frogs", order: 0 });
      const activityId = await ctx.db.insert("activities", {
        lessonId,
        title: "Design a frog trap",
        kind: "online",
        systemPrompt: "...",
        order: 0,
      });
      const paperId = await ctx.db.insert("activities", {
        lessonId,
        title: "Pond sketch on paper",
        kind: "offline",
        systemPrompt: "...",
        order: 1,
      });
      const homeId = await ctx.db.insert("activities", {
        lessonId,
        title: "Take-home pond walk",
        kind: "offline",
        systemPrompt: "...",
        order: 2,
      });
      const sessionId = await ctx.db.insert("sessions", {
        userId: scholarId,
        title: "Frog trap ideas",
        isArchived: false,
        unitId,
        lessonId,
        activityId,
        lastMessageAt: TUESDAY_11AM - HOUR,
      });
      // Raw words and teacher-facing prose that must never reach a parent.
      await ctx.db.insert("messages", {
        sessionId,
        role: "user",
        content: "RAWCHAT my brother is mean",
        flagged: false,
      } as never);
      await ctx.db.insert("analyses", {
        sessionId,
        summary: "OBSERVERPROSE drifted off task",
        concernFlags: ["CONCERNFLAG"],
      } as never);
      const base = {
        scholarId,
        domain: "science",
        observedAt: TUESDAY_11AM - HOUR,
        sessionId,
        masteryLevel: 3,
        confidenceScore: 0.8,
        attemptContext: "session",
        studentInitiated: false,
        isSuperseded: false,
      };
      await ctx.db.insert("masteryObservations", {
        ...base,
        conceptLabel: "Designing a fair test",
        transcriptExcerpt: "EXCERPTWORDS",
        evidenceSummary: "Planned a trap that lets frogs out unharmed.",
        evidenceType: "direct_demonstration",
      });
      await ctx.db.insert("masteryObservations", {
        ...base,
        conceptLabel: "Food webs",
        transcriptExcerpt: "EXCERPTWORDS",
        evidenceSummary: "MISCONCEPTIONTEXT thinks frogs eat plants",
        evidenceType: "misconception_signal",
      });
      await ctx.db.insert("activityCompletions", {
        scholarId,
        activityId: paperId,
        unitId,
        completedAt: TUESDAY_11AM - 2 * HOUR,
        note: "TEACHERNOTE",
      });
      await ctx.db.insert("activityCompletions", {
        scholarId,
        activityId: homeId,
        unitId,
        completedAt: TUESDAY_11AM - 2 * HOUR,
        source: "scholar_home",
      });
      return { scholarId };
    });
  }

  test("summaries and titles only: no messages, no observer prose, no misconception", async () => {
    const t = newTest();
    const world = await oneSchoolFamily(t);
    await seedDay(t, world);
    const child = world.schools[0].scholars[0];
    const out = await runDayTool(t, [child.id], child.name);
    const parsed = JSON.parse(out);
    const today = parsed.days[0];
    expect(today.day).toBe("2026-11-17");
    expect(parsed.days[1].day).toBe("2026-11-16");
    // The session's own title ("Frog trap ideas") is generated from the
    // child's first message, so a family sees the activity's title.
    expect(today.sessions).toEqual([
      {
        title: "Design a frog trap",
        unit: "Pond life",
        lesson: "Frogs",
        activity: "Design a frog trap",
        subject: "Science",
        whatTheyDid: ["Planned a trap that lets frogs out unharmed."],
      },
    ]);
    // The paper activity a teacher marked done is listed; the child's own
    // "I did it" on take-home work is not.
    expect(today.offBunnyPad).toEqual([
      { activity: "Pond sketch on paper", unit: "Pond life", subject: "Science", inClass: false, markedDone: true },
    ]);
    for (const secret of ["RAWCHAT", "OBSERVERPROSE", "CONCERNFLAG", "EXCERPTWORDS", "MISCONCEPTIONTEXT", "TEACHERNOTE"]) {
      expect(out).not.toContain(secret);
    }
  });

  test("a session the child started on their own is listed without its title or evidence; an assigned one keeps its title", async () => {
    const t = newTest();
    const world = await oneSchoolFamily(t);
    await seedDay(t, world);
    const child = world.schools[0].scholars[0];
    await t.run(async (ctx) => {
      const sessionId = await ctx.db.insert("sessions", {
        userId: child.id,
        title: "SELFSTARTEDTITLE",
        isArchived: false,
        lastMessageAt: TUESDAY_11AM - HOUR / 2,
        analysisSummary: "OBSERVERPROSE",
      });
      await ctx.db.insert("masteryObservations", {
        scholarId: child.id,
        domain: "science",
        observedAt: TUESDAY_11AM - HOUR / 2,
        sessionId,
        masteryLevel: 3,
        confidenceScore: 0.8,
        attemptContext: "session",
        studentInitiated: true,
        isSuperseded: false,
        conceptLabel: "Volcanoes",
        transcriptExcerpt: "EXCERPTWORDS",
        evidenceSummary: "SELFSTARTEDEVIDENCE",
        evidenceType: "direct_demonstration",
      });
    });
    const out = await runDayTool(t, [child.id], child.name);
    const sessions = JSON.parse(out).days[0].sessions;
    expect(sessions.map((s: { title: string }) => s.title)).toEqual([
      "Design a frog trap",
      SELF_STARTED_SESSION_TITLE,
    ]);
    expect(out).not.toContain("Frog trap ideas");
    expect(sessions[1]).toEqual({
      title: SELF_STARTED_SESSION_TITLE,
      unit: null,
      lesson: null,
      activity: null,
      subject: null,
      whatTheyDid: [],
    });
    for (const secret of ["SELFSTARTEDTITLE", "SELFSTARTEDEVIDENCE", "OBSERVERPROSE", "EXCERPTWORDS"]) {
      expect(out).not.toContain(secret);
    }

    // Staff see the real title.
    const staff = await t.run(async (ctx) =>
      readScholarRecentDays(ctx, (await ctx.db.get(child.id))!, TUESDAY_11AM, undefined, "staff"),
    );
    expect(JSON.stringify(staff)).toContain("SELFSTARTEDTITLE");
    expect(JSON.stringify(staff)).toContain("Frog trap ideas");
  });

  test("a session in the child's own Independent Study unit is withheld too", async () => {
    const t = newTest();
    const world = await oneSchoolFamily(t);
    const child = world.schools[0].scholars[0];
    await t.run(async (ctx) => {
      const unitId = await ctx.db.insert("units", {
        teacherId: world.schools[0].teacher.id,
        title: "OWNUNITTITLE",
        isActive: true,
        authorScholarId: child.id,
      });
      await ctx.db.insert("sessions", {
        userId: child.id,
        title: "OWNSESSIONTITLE",
        isArchived: false,
        unitId,
        lastMessageAt: TUESDAY_11AM - HOUR,
      });
    });
    const out = await runDayTool(t, [child.id], child.name);
    expect(JSON.parse(out).days[0].sessions.map((s: { title: string }) => s.title)).toEqual([
      SELF_STARTED_SESSION_TITLE,
    ]);
    expect(out).not.toContain("OWNUNITTITLE");
    expect(out).not.toContain("OWNSESSIONTITLE");
  });

  test("only the parent's own children: another family's child at another school is refused", async () => {
    const t = newTest();
    const world = await oneSchoolFamily(t);
    const own = world.schools[0].scholars[0];
    const other = world.schools[1].scholars[0];
    const out = await runDayTool(t, [own.id], other.name);
    expect(out).toContain("No scholar found");
  });

  test("staff over the connector: another school's scholar resolves to nothing", async () => {
    const t = newTest();
    const world = await oneSchoolFamily(t);
    const asTeacher = await world.as.staffOf(world.schools[0]);
    const own = await asTeacher.query(api.mcp.getScholarRecentDays, {
      scholarName: world.schools[0].scholars[0].name,
    });
    expect(own?.days.length).toBe(2);
    const other = await asTeacher.query(api.mcp.getScholarRecentDays, {
      scholarName: world.schools[1].scholars[0].name,
    });
    expect(other).toBeNull();
  });

  test("a parent can't reach the read over the connector", async () => {
    const t = newTest();
    const world = await oneSchoolFamily(t);
    const parent = world.schools[0].parents[0];
    const asParent = await world.as.parent(parent);
    await expect(
      asParent.query(api.mcp.getScholarRecentDays, { scholarName: parent.children[0].name }),
    ).rejects.toThrow();
  });

  test("the internal read refuses a non-scholar", async () => {
    const t = newTest();
    const world = await oneSchoolFamily(t);
    const result = await t.run((ctx) =>
      ctx.runQuery(internal.scholarRecentDays.forParentAide, { scholarId: world.schools[0].teacher.id }),
    );
    expect(result).toBeNull();
  });
});

describe("the Math page's tiles for the parent aide", () => {
  const area = (fluentSkills: number) => ({
    domain: `d${fluentSkills}`,
    label: "Area",
    gradeValue: 3.4,
    gradeLabel: "Grade 3.4",
    highestGradeValue: 3,
    highestGradeLabel: "Grade 3.0",
    fluentSkills,
    placementSkills: 0,
    series: [],
    growth: null,
  });
  const pace = (learnedSkills: number) => ({
    learnedMonths: 4.5,
    schoolMonths: 3.2,
    pace: 1.4,
    learnedSkills,
    knownSkills: 0,
    periodLabel: "Fall",
    periodStartsAt: 0,
    windowStartsAt: 0,
    windowStartsDay: "2026-08-17",
  });
  const portrait = (domains: ReturnType<typeof area>[], learnedSkills: number): Pick<MathPortrait, "domains" | "overall"> => ({
    domains,
    overall: {
      level: {
        value: 3.4,
        baseValue: 0,
        dailyValue: 3.4,
        placementValue: 0,
        dailySkills: 30,
        placementSkills: 0,
        solidThroughRank: 2,
        bands: [],
      },
      enrolledGradeRank: 3,
      pace: pace(learnedSkills) as never,
    },
  });

  test("the level when the page shows it, and never a pace", () => {
    expect(parentMathOverall(portrait([area(10), area(12)], 20))).toEqual({
      gradeLevel: "Grade 3.4",
      enrolledGrade: "3",
    });
  });

  test("nothing with fewer than two solid areas, however much was learned", () => {
    expect(parentMathOverall(portrait([area(10), area(3)], 20))).toBeNull();
  });

  test("a portrait read without the overall level gives the aide none", () => {
    expect(parentMathOverall({ domains: [area(10), area(12)] })).toBeNull();
  });
});

describe("the parent aide's math read", () => {
  const WNA = "whole-number-arithmetic";
  const FRAC = "fraction-arithmetic";

  /** Two solid areas (9 grade-3 skills each, all fluent in daily work), each
   *  skill tagged with one Common Core code; one fraction standard has a name. */
  async function seedMath(t: T, scholarId: Id<"users">) {
    await t.run(async (ctx) => {
      const documentId = await ctx.db.insert("standardsDocuments", {
        asnDocumentId: "TEST-CCSS-MATH",
        title: "Common Core math",
        subject: "Mathematics",
        jurisdiction: "CCSS",
      });
      await ctx.db.insert("standards", {
        asnId: "TEST-3-NF-1",
        notation: "3.NF.1",
        description: "Understand a fraction 1/b as one part of a whole cut into b equal parts.",
        gradeLevels: ["3"],
        subject: "Mathematics",
        statementLabel: "Standard",
        isLeaf: true,
        documentId,
      });
      for (const [domain, prefix] of [[WNA, "3.OA.A"], [FRAC, "3.NF.A"]] as const) {
        for (let i = 1; i <= 9; i++) {
          const nodeKey = `${domain}-skill-${i}`;
          await ctx.db.insert("knowledgeNodes", {
            nodeKey,
            label: nodeKey,
            domain,
            grade: "3",
            standardCodes: [{ framework: "CCSS", code: `${prefix}.${i}` }],
          });
          await ctx.db.insert("practiceMastery", {
            scholarId,
            skillKey: nodeKey,
            domain,
            repetition: 5,
            halfLifeDays: 30,
            frontier: false,
            source: "practice",
            updatedAt: TUESDAY_11AM,
            becameFluentAt: TUESDAY_11AM - 30 * 24 * HOUR,
            frontierAdvancedAt: TUESDAY_11AM - 30 * 24 * HOUR,
          });
        }
      }
    });
  }

  async function practiceResult(t: T, childId: Id<"users">, childName: string, guardianScopedParentAide: boolean) {
    const tools = await makeScholarReadTools(
      actionCtx(t),
      () => {},
      ROLES.PARENT,
      new Set([childId]),
      "",
      undefined,
      undefined,
      false,
      { guardianScopedParentAide },
    );
    const tool = tools.find((tt) => tt.name === "get_scholar_practice")!;
    return JSON.parse(String(await tool.run({ scholarName: childName } as never)));
  }

  test("the in-app aide gets the overall level and all of math's standards; other parent callers don't", async () => {
    const t = newTest();
    const world = await oneSchoolFamily(t);
    const child = world.schools[0].scholars[0];
    await seedMath(t, child.id);

    const roleOnly = await practiceResult(t, child.id, child.name, false);
    expect(roleOnly.mathPortrait.overall).toBeUndefined();
    expect(JSON.stringify(roleOnly)).not.toContain("commonCoreStandards");

    const aide = await practiceResult(t, child.id, child.name, true);
    expect(aide.mathPortrait.overall.gradeLevel).toMatch(/^Grade /);
    const grade3 = aide.mathPortrait.commonCoreStandards.find((g: { grade: string }) => g.grade === "3");
    expect(grade3).toMatchObject({ grade: "3" });
    expect(grade3.standards.find((st: { code: string }) => st.code === "3.NF.1")).toEqual({
      code: "3.NF.1",
      name: "Understand a fraction 1/b as one part of a whole cut into b equal parts.",
      shown: true,
      shownBy: "daily_work",
    });
  });

  test("the portal read always carries the standards; the old preview arg changes nothing", async () => {
    const t = newTest();
    const world = await oneSchoolFamily(t);
    const parent = world.schools[0].parents[0];
    const child = parent.children[0];
    await seedMath(t, child.id);
    const asParent = await world.as.parent(parent);
    const portrait = await asParent.query(api.parents.childMathPortrait, { scholarId: child.id });
    expect(portrait.overall?.standards?.length).toBeGreaterThan(0);
    // A tab loaded before the launch still sends `preview`; it is ignored.
    const legacy = await asParent.query(api.parents.childMathPortrait, { scholarId: child.id, preview: true });
    expect(legacy).toEqual({ ...portrait, asOfMs: legacy.asOfMs });
    // Another family's child stays refused.
    await expect(
      asParent.query(api.parents.childMathPortrait, { scholarId: world.schools[1].scholars[0].id }),
    ).rejects.toThrow();
  });
});
