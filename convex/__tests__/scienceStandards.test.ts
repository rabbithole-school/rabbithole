// Skills › Science end to end in convex-test: the class matrix counts each
// band and strand's expectations as shown / wrong idea / seen at the level-2
// bar, a scholar's panel lists the notes behind each expectation, a group's
// strand counts who has shown each one, "Doesn't fit" takes a tag off and a
// re-tag can't put it back, "Put back" restores it, and another school's
// teacher is refused. Every person is made up (the makeWorld cast).

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { makeWorld } from "./factories/world";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

const _make = () => convexTest(schema, modules);
type T = ReturnType<typeof _make>;

// Grade 3 has three expectations here, grade 5 one, middle school one. The
// high-school and K–2 engineering rows are science leaves the page leaves out.
const CODES = ["3-LS4-3", "3-LS3-1", "3-PS2-1", "5-LS2-1", "MS-LS2-4", "HS-LS1-1", "K-2-ETS1-1"] as const;

async function seedNgss(t: T): Promise<Record<string, Id<"standards">>> {
  return await t.run(async (ctx) => {
    const documentId = await ctx.db.insert("standardsDocuments", {
      asnDocumentId: "D2454348",
      title: "Next Generation Science Standards",
      subject: "Science",
      jurisdiction: "NGSS",
    });
    const ids: Record<string, Id<"standards">> = {};
    for (const code of CODES) {
      ids[code] = await ctx.db.insert("standards", {
        asnId: `asn-${code}`,
        notation: code,
        description: `Expectation ${code}`,
        gradeLevels: ["3"],
        subject: "Science",
        statementLabel: "Performance Expectation",
        isLeaf: true,
        documentId,
      });
    }
    // A math standard, to prove the "Doesn't fit" action refuses it.
    ids["3.NF.1"] = await ctx.db.insert("standards", {
      asnId: "asn-3.NF.1",
      notation: "3.NF.1",
      description: "Understand a fraction 1/b",
      gradeLevels: ["3"],
      subject: "Mathematics",
      statementLabel: "Standard",
      isLeaf: true,
      documentId,
    });
    return ids;
  });
}

async function note(
  t: T,
  scholarId: Id<"users">,
  standardIds: Id<"standards">[] | undefined,
  over: {
    level?: number;
    wrongIdea?: boolean;
    addressed?: boolean;
    superseded?: boolean;
    observedAt?: number;
    summary?: string;
  } = {},
) {
  return await t.run((ctx) =>
    ctx.db.insert("masteryObservations", {
      scholarId,
      conceptLabel: "A science idea",
      domain: "Biology",
      observedAt: over.observedAt ?? Date.now(),
      transcriptExcerpt: "(fixture)",
      masteryLevel: over.level ?? 2,
      confidenceScore: 0.8,
      evidenceSummary: over.summary ?? "Reasoned about it in their own words.",
      evidenceType: over.wrongIdea ? "misconception_signal" : "direct_demonstration",
      attemptContext: "tutor session",
      studentInitiated: false,
      isSuperseded: over.superseded ?? false,
      ...(over.addressed ? { misconceptionStatus: "addressed" as const } : {}),
      ...(standardIds === undefined ? {} : { standardIds }),
    }),
  );
}

describe("the class matrix", () => {
  test("counts each band at the level-2 bar, wrong ideas and notes below it apart", async () => {
    const t = _make();
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);

    await note(t, scholar.id, [ids["3-LS4-3"]], { level: 1.5 }); // the bar, rounded: shown
    await note(t, scholar.id, [ids["3-LS3-1"]], { level: 1, wrongIdea: true }); // wrong idea only
    await note(t, scholar.id, [ids["3-PS2-1"]], { level: 1.4 }); // below the bar
    await note(t, scholar.id, [ids["5-LS2-1"]], { level: 1, wrongIdea: true });
    await note(t, scholar.id, [ids["5-LS2-1"]], { level: 2.8 }); // shown beats the wrong idea
    await note(t, scholar.id, [ids["MS-LS2-4"]], { level: 3, superseded: true }); // superseded: ignored
    await note(t, scholar.id, [ids["HS-LS1-1"], ids["K-2-ETS1-1"]], { level: 3 }); // no band

    const matrix = await teacher.query(api.scienceStandards.forScholars, { scholarIds: [scholar.id] });
    // Only the band and strand pairs that hold expectations, in NGSS order.
    expect(matrix.totals).toEqual([
      { band: "3", strand: "PS", total: 1 },
      { band: "3", strand: "LS", total: 2 },
      { band: "5", strand: "LS", total: 1 },
      { band: "MS", strand: "LS", total: 1 },
    ]);
    const cell = (band: string, strand: string) =>
      matrix.scholars[0].cells.find((c) => c.band === band && c.strand === strand);
    expect(cell("3", "LS")).toEqual({ band: "3", strand: "LS", shown: 1, wrongIdea: 1, seen: 0 });
    expect(cell("3", "PS")).toEqual({ band: "3", strand: "PS", shown: 0, wrongIdea: 0, seen: 1 });
    expect(cell("5", "LS")).toEqual({ band: "5", strand: "LS", shown: 1, wrongIdea: 0, seen: 0 });
    expect(cell("MS", "LS")).toEqual({ band: "MS", strand: "LS", shown: 0, wrongIdea: 0, seen: 0 });
  });

  test("a wrong idea a teacher marked addressed counts as seen, not as a wrong idea", async () => {
    const t = _make();
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    await note(t, scholar.id, [ids["3-LS3-1"]], { level: 1, wrongIdea: true, addressed: true });

    const matrix = await teacher.query(api.scienceStandards.forScholars, { scholarIds: [scholar.id] });
    expect(matrix.scholars[0].cells.find((c) => c.band === "3" && c.strand === "LS")).toEqual({
      band: "3",
      strand: "LS",
      shown: 0,
      wrongIdea: 0,
      seen: 1,
    });
    const panel = await teacher.query(api.scienceStandards.forScholarStrand, { scholarId: scholar.id });
    const row = panel.expectations.find((e) => e.code === "3-LS3-1")!;
    expect(row.state).toBe("seen");
    expect(row.notes.map((n) => [n.isWrongIdea, n.isAddressed])).toEqual([[true, true]]);
  });

  test("another school's teacher gets nothing back", async () => {
    const t = _make();
    const world = await makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false });
    const foreign = await world.as.staffOf(world.schools[1]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    await note(t, scholar.id, [ids["3-LS4-3"]]);

    const matrix = await foreign.query(api.scienceStandards.forScholars, { scholarIds: [scholar.id] });
    expect(matrix.scholars).toEqual([]);
    const group = await foreign.query(api.scienceStandards.forGroupStrand, { scholarIds: [scholar.id], strand: "LS" });
    expect(group.scholarCount).toBe(0);
    expect(group.expectations.every((e) => e.shownBy === 0 && e.wrongIdeaBy === 0 && e.seenBy === 0)).toBe(true);
  });
});

describe("a strand across a group", () => {
  test("counts how many scholars showed each expectation in the strand", async () => {
    const t = _make();
    const world = await makeWorld(t, { schools: 1, scholarsPerSchool: 2, parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const [a, b] = world.schools[0].scholars;
    const ids = await seedNgss(t);
    await note(t, a.id, [ids["3-LS4-3"]], { level: 2 });
    await note(t, b.id, [ids["3-LS4-3"]], { level: 2.5 });
    await note(t, b.id, [ids["3-LS3-1"]], { level: 1, wrongIdea: true });
    await note(t, a.id, [ids["5-LS2-1"]], { level: 1 });
    await note(t, a.id, [ids["3-PS2-1"]], { level: 3 }); // another strand

    const group = await teacher.query(api.scienceStandards.forGroupStrand, { scholarIds: [a.id, b.id], strand: "LS" });
    expect(group.scholarCount).toBe(2);
    expect(group.expectations.map((e) => [e.code, e.band, e.shownBy, e.wrongIdeaBy, e.seenBy])).toEqual([
      ["3-LS3-1", "3", 0, 1, 0],
      ["3-LS4-3", "3", 2, 0, 0],
      ["5-LS2-1", "5", 0, 0, 1],
      ["MS-LS2-4", "MS", 0, 0, 0],
    ]);
  });

  test("a scholar's strand lists only that strand, with each expectation's band", async () => {
    const t = _make();
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    await seedNgss(t);
    const panel = await teacher.query(api.scienceStandards.forScholarStrand, { scholarId: scholar.id, strand: "PS" });
    expect(panel.strand).toBe("PS");
    expect(panel.expectations.map((e) => [e.code, e.band, e.state])).toEqual([["3-PS2-1", "3", "not_seen"]]);
  });
});

describe("a scholar's panel and the spot check", () => {
  test("lists notes newest first; Doesn't fit sticks through a re-tag; Put back restores", async () => {
    const t = _make();
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    const older = await note(t, scholar.id, [ids["3-LS4-3"]], { level: 2.4, observedAt: 1_000, summary: "older" });
    const newer = await note(t, scholar.id, [ids["3-LS4-3"], ids["3-PS2-1"]], {
      level: 1,
      observedAt: 2_000,
      summary: "newer",
    });

    const read = () => teacher.query(api.scienceStandards.forScholarStrand, { scholarId: scholar.id });
    const row = async (code: string) => (await read()).expectations.find((e) => e.code === code)!;

    const habitats = await row("3-LS4-3");
    expect(habitats.state).toBe("shown");
    expect(habitats.notes.map((n) => [n.evidenceSummary, n.removed])).toEqual([
      ["newer", false],
      ["older", false],
    ]);
    expect((await read()).expectations.map((e) => e.code)).toEqual([
      "3-LS3-1",
      "3-LS4-3",
      "3-PS2-1",
      "5-LS2-1",
      "MS-LS2-4",
    ]);

    // Doesn't fit on the older note: the expectation drops to "seen" (the
    // newer note is below the bar), and the older note stays listed, marked.
    await teacher.mutation(api.scienceStandards.setTagRejected, {
      observationId: older,
      standardId: habitats.standardId,
      rejected: true,
    });
    const afterReject = await row("3-LS4-3");
    expect(afterReject.state).toBe("seen");
    expect(afterReject.notes.map((n) => [n.evidenceSummary, n.removed])).toEqual([
      ["newer", false],
      ["older", true],
    ]);

    // A re-tag that names it again can't put it back.
    await t.run(async (ctx) => {
      await ctx.runMutation(internal.masteryObservations.clearStandardIds, { observationIds: [older] });
      await ctx.runMutation(internal.masteryObservations.patchStandardIds, {
        observationId: older,
        standardIds: [ids["3-LS4-3"], ids["3-PS2-1"]],
      });
    });
    const olderDoc = await t.run((ctx) => ctx.db.get(older));
    expect(olderDoc?.standardIds).toEqual([ids["3-PS2-1"]]);
    expect(olderDoc?.rejectedStandardIds).toEqual([ids["3-LS4-3"]]);

    // Put back restores it.
    await teacher.mutation(api.scienceStandards.setTagRejected, {
      observationId: older,
      standardId: habitats.standardId,
      rejected: false,
    });
    expect((await row("3-LS4-3")).state).toBe("shown");
    const restored = await t.run((ctx) => ctx.db.get(older));
    expect(restored?.standardIds).toEqual([ids["3-PS2-1"], ids["3-LS4-3"]]);
    expect(restored?.rejectedStandardIds).toEqual([]);

    // The newer note's other tag was never touched.
    expect((await t.run((ctx) => ctx.db.get(newer)))?.standardIds).toEqual([ids["3-LS4-3"], ids["3-PS2-1"]]);
  });

  test("Put back on a note waiting to be re-tagged leaves it for the tagger", async () => {
    const t = _make();
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    const obs = await note(t, scholar.id, [ids["3-LS4-3"]]);
    await teacher.mutation(api.scienceStandards.setTagRejected, {
      observationId: obs,
      standardId: ids["3-LS4-3"],
      rejected: true,
    });
    await t.run((ctx) => ctx.runMutation(internal.masteryObservations.clearStandardIds, { observationIds: [obs] }));

    await teacher.mutation(api.scienceStandards.setTagRejected, {
      observationId: obs,
      standardId: ids["3-LS4-3"],
      rejected: false,
    });
    const doc = await t.run((ctx) => ctx.db.get(obs));
    expect(doc?.standardIds).toBeUndefined();
    expect(doc?.rejectedStandardIds).toEqual([]);
  });

  test("a re-tag naming another imported row for the same code stays off", async () => {
    const t = _make();
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    // A second row for 3-LS4-3, as a re-import can leave. The page offers the
    // first row; the tagger may name the second.
    const second = await t.run(async (ctx) => {
      const first = await ctx.db.get(ids["3-LS4-3"]);
      const { _id, _creationTime, ...rest } = first!;
      return ctx.db.insert("standards", { ...rest, asnId: "asn-3-LS4-3-again" });
    });
    const obs = await note(t, scholar.id, [ids["3-LS4-3"]]);
    const panel = await teacher.query(api.scienceStandards.forScholarStrand, { scholarId: scholar.id });
    expect(panel.expectations.filter((e) => e.code === "3-LS4-3")).toHaveLength(1);

    await teacher.mutation(api.scienceStandards.setTagRejected, {
      observationId: obs,
      standardId: ids["3-LS4-3"],
      rejected: true,
    });
    await t.run((ctx) =>
      ctx.runMutation(internal.masteryObservations.patchStandardIds, {
        observationId: obs,
        standardIds: [second, ids["3-PS2-1"]],
      }),
    );
    expect((await t.run((ctx) => ctx.db.get(obs)))?.standardIds).toEqual([ids["3-PS2-1"]]);
  });

  test("Doesn't fit on a note waiting to be re-tagged still keeps the tag off", async () => {
    const t = _make();
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    // The panel was loaded before a re-tag cleared the note's tags.
    const obs = await note(t, scholar.id, undefined);

    await teacher.mutation(api.scienceStandards.setTagRejected, {
      observationId: obs,
      standardId: ids["3-LS4-3"],
      rejected: true,
    });
    const waiting = await t.run((ctx) => ctx.db.get(obs));
    expect(waiting?.standardIds).toBeUndefined();
    expect(waiting?.rejectedStandardIds).toEqual([ids["3-LS4-3"]]);

    await t.run((ctx) =>
      ctx.runMutation(internal.masteryObservations.patchStandardIds, {
        observationId: obs,
        standardIds: [ids["3-LS4-3"]],
      }),
    );
    expect((await t.run((ctx) => ctx.db.get(obs)))?.standardIds).toEqual([]);
  });

  test("a note that replaces one keeps the tags a teacher took off it", async () => {
    const t = _make();
    const world = await makeWorld(t, { schools: 1, parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    const old = await note(t, scholar.id, [ids["3-LS4-3"]]);
    await teacher.mutation(api.scienceStandards.setTagRejected, {
      observationId: old,
      standardId: ids["3-LS4-3"],
      rejected: true,
    });
    const record = (args: { conceptLabel: string; supersedesObservationId?: string }) =>
      t.run((ctx) =>
        ctx.runMutation(internal.masteryObservations.record, {
          scholarId: scholar.id,
          domain: "Biology",
          transcriptExcerpt: "(fixture)",
          masteryLevel: 2.5,
          confidenceScore: 0.8,
          evidenceSummary: "Came back to the idea a week later.",
          evidenceType: "direct_demonstration",
          attemptContext: "tutor session",
          studentInitiated: false,
          ...args,
        }),
      );

    // The observer names the note it replaces.
    const named = await record({ conceptLabel: "Habitats and survival", supersedesObservationId: old });
    expect((await t.run((ctx) => ctx.db.get(named)))?.rejectedStandardIds).toEqual([ids["3-LS4-3"]]);

    // The near-duplicate backstop replaces it without being told.
    const merged = await record({ conceptLabel: "Habitats and survival" });
    expect((await t.run((ctx) => ctx.db.get(named)))?.isSuperseded).toBe(true);
    expect((await t.run((ctx) => ctx.db.get(merged)))?.rejectedStandardIds).toEqual([ids["3-LS4-3"]]);

    // So the re-tag of the newest note leaves it off, and the panel still
    // offers Put back.
    await t.run((ctx) =>
      ctx.runMutation(internal.masteryObservations.patchStandardIds, {
        observationId: merged,
        standardIds: [ids["3-LS4-3"]],
      }),
    );
    const panel = await teacher.query(api.scienceStandards.forScholarStrand, { scholarId: scholar.id });
    const row = panel.expectations.find((e) => e.code === "3-LS4-3")!;
    expect(row.state).toBe("not_seen");
    expect(row.notes.map((n) => [n.id, n.removed])).toEqual([[merged, true]]);
  });

  test("refuses another school's teacher and a standard that isn't a science expectation", async () => {
    const t = _make();
    const world = await makeWorld(t, { parentsPerSchool: 0, includePlatformAdmin: false });
    const teacher = await world.as.staffOf(world.schools[0]);
    const foreign = await world.as.staffOf(world.schools[1]);
    const scholar = world.schools[0].scholars[0];
    const ids = await seedNgss(t);
    const obs = await note(t, scholar.id, [ids["3-LS4-3"], ids["3.NF.1"]]);

    await expect(
      foreign.query(api.scienceStandards.forScholarStrand, { scholarId: scholar.id }),
    ).rejects.toThrow();
    await expect(
      foreign.mutation(api.scienceStandards.setTagRejected, {
        observationId: obs,
        standardId: ids["3-LS4-3"],
        rejected: true,
      }),
    ).rejects.toThrow();
    await expect(
      teacher.mutation(api.scienceStandards.setTagRejected, {
        observationId: obs,
        standardId: ids["3.NF.1"],
        rejected: true,
      }),
    ).rejects.toThrow(/science expectation/);
    expect((await t.run((ctx) => ctx.db.get(obs)))?.standardIds).toEqual([ids["3-LS4-3"], ids["3.NF.1"]]);
  });
});
