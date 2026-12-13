// The fake Convex ctx under the real /aide-stream handler. The handler, the
// system prompt it builds, the tools it assembles and every tool's own `run`
// (argument parsing, validation, result text) are the shipped code. Only the
// database edge is replaced: each ctx.runQuery / runMutation / runAction is
// answered here by function name, from the fictional fixtures.
//
// The one write that matters, teacherAide:createScholarActivity, applies the
// SAME contract normalizer the real mutation applies (buildContractPatch), so
// a contract the real write path would refuse is refused here too, with the
// same error text, and what gets recorded is what would have been stored.

let nextId = 1;
const newId = (table) => `${table}_new${String(nextId++).padStart(3, "0")}`;

export function makeFakeCtx({ mod, world, teacher, institutionId, chat, rec }) {
  const { getFunctionName, buildContractPatch, costOf } = mod;
  const allUnits = () => [...world.units, ...world.created.units];
  const findUnit = (id) => allUnits().find((u) => u.id === id);
  const findLesson = (id) => {
    for (const u of allUnits()) {
      const l = u.lessons.find((x) => x.id === id);
      if (l) return { unit: u, lesson: l };
    }
    return null;
  };

  const handlers = {
    // ── auth / caller ──
    "users:isSessionImpersonating": () => false,
    "users:isSessionOwnerReadOnly": () => false,
    "users:getByIdInternal": () => teacher,
    "users:hasCurriculumAccessInternal": () => false,
    // First-party tool families a primary-school teacher gets in production.
    "mentava:canOfferMentavaTools": () => true,
    "admissionsAgent:tierForUser": () => "none",
    "foyerCalendar:canOfferFoyerCalendarTools": () => true,
    "receptionAttendance:canOfferAttendanceTools": () => true,
    "usage:resolveInstitution": () => institutionId,
    "institutions:promptProfile": () => mod.DEFAULT_INSTITUTION_PROMPT_PROFILE,
    "institutions:staffTimeZone": () => "Pacific/Honolulu",
    "curriculumAssistant:resolveAideScholarLens": () => ({
      unrestricted: false,
      scholarIds: world.scholars.map((s) => s.id),
      lensLabel: null,
    }),
    // ── the chat itself ──
    "curriculumAssistant:getContextForChat": () => ({
      messages: chat.messages.map((m) => ({ ...m, attachments: [] })),
      scholarContext: null,
    }),
    "curriculumAssistant:updateStreamContent": () => null,
    "curriculumAssistant:isStopRequested": () => false,
    "curriculumAssistant:finalizeStream": (args) => {
      rec.finalContent = args.content;
      return null;
    },
    "curriculumAssistant:getSessionFirstExchange": () => ({
      firstUserMessage: null,
      firstAssistantMessage: null,
    }),
    "usage:record": (args) => {
      rec.costUsd += costOf(args.model, args);
      rec.usage.push(args);
      return null;
    },
    // ── read-only lookups ──
    "curriculumAssistant:listScholarsInternal": () => ({
      scholars: world.scholars,
      extendedEducationOmitted: 0,
    }),
    "curriculumAssistant:listScholarGroupsInternal": () => world.groups,
    "curriculumAssistant:listUnitsInternal": () =>
      allUnits().map(({ lessons, subject, ...u }) => u),
    "curriculumAssistant:checkUnitEditAccessForAide": () => ({ ok: true }),
    "curriculumAssistant:getUnitDetails": (args) => {
      const u = findUnit(args.unitId);
      if (!u) return null;
      return {
        title: u.title,
        unpublished: false,
        description: u.description ?? null,
        systemPrompt: null,
        rubric: null,
        targetBloomLevel: null,
        persona: null,
        perspective: null,
        process: null,
        activityDetailsIncluded: args.includeActivityDetails ?? false,
        lessons: u.lessons,
      };
    },
    "activities:listByLessonInternal": (args) => {
      const hit = findLesson(args.lessonId);
      return (hit?.lesson.activities ?? []).map((a) => ({
        _id: a.id,
        title: a.title,
        kind: a.kind === "vibecode" ? "online" : a.kind,
        appActivity: a.kind === "vibecode" ? true : undefined,
      }));
    },
    "assignments:anyAssignmentReferencesActivityInternal": () => false,
    // ── writes (recorded, never stored anywhere real) ──
    "teacherAide:createCurriculumUnit": (args) => {
      const existing = allUnits().find(
        (u) => u.title.toLowerCase() === String(args.title).trim().toLowerCase(),
      );
      if (existing) return { unitId: existing.id, existed: true };
      const u = {
        id: newId("units"),
        title: args.title,
        description: args.description ?? null,
        subject: args.subject,
        isActive: true,
        isQuest: false,
        unpublished: true,
        targetBloomLevel: null,
        personaTitle: null,
        perspectiveTitle: null,
        processTitle: null,
        lessons: [],
        bigIdea: args.bigIdea,
        essentialQuestions: args.essentialQuestions,
        enduringUnderstandings: args.enduringUnderstandings,
      };
      world.created.units.push(u);
      rec.writes.push({ fn: "createCurriculumUnit", args });
      return { unitId: u.id, existed: false };
    },
    "teacherAide:createScholarLesson": (args) => {
      const u = findUnit(args.unitId);
      if (!u) throw new Error("Unit not found");
      const existing = u.lessons.find(
        (l) => l.title.toLowerCase() === String(args.title).trim().toLowerCase(),
      );
      if (existing) return { lessonId: existing.id, existed: true };
      const l = { id: newId("lessons"), title: args.title, order: u.lessons.length, activities: [], strand: args.strand };
      u.lessons.push(l);
      rec.writes.push({ fn: "createScholarLesson", args });
      return { lessonId: l.id, existed: false };
    },
    "teacherAide:createScholarActivity": (args) => {
      const hit = findLesson(args.lessonId);
      if (!hit) throw new Error("Lesson not found");
      const kind = args.kind ?? "online";
      const target = kind === "vibecode" ? { kind: "vibecode" } : { kind };
      // The real write path's contract rules (lib/buildContract.ts). Throws
      // exactly as the mutation would.
      const patch = buildContractPatch(target, {
        buildContract: args.buildContract,
        allowSilence: args.allowSilence,
      });
      const existing = hit.lesson.activities.find(
        (a) => a.title.toLowerCase() === String(args.title).trim().toLowerCase(),
      );
      const id = existing?.id ?? newId("activities");
      if (!existing) {
        hit.lesson.activities.push({ id, title: args.title, kind, order: hit.lesson.activities.length });
      }
      rec.writes.push({ fn: "createScholarActivity", args });
      if (kind === "vibecode") {
        rec.created.push({
          activityId: id,
          title: args.title,
          unitId: hit.unit.id,
          unit: hit.unit,
          lesson: hit.lesson,
          storedContract: patch.buildContract ?? null,
          rawContract: args.buildContract ?? null,
          editAccess: args.editAccess ?? "always (default)",
          starterAppId: args.starterAppId ?? null,
          appRequest: args.appRequest ?? null,
          brief: args.systemPrompt ?? null,
          scholarDescription: args.scholarDescription ?? null,
        });
      }
      return {
        activityId: id,
        existed: Boolean(existing),
        kind: kind === "vibecode" ? "vibecode" : kind,
        deliverableAttached: kind === "vibecode",
        advanceRubricAttached: false,
        unitId: hit.unit.id,
      };
    },
    "customApps:createStaticApp": (args) => {
      const id = newId("customApps");
      world.created.apps.push({ id, name: args.name });
      rec.writes.push({ fn: "createStaticApp", args: { name: args.name, htmlBytes: args.html.length } });
      return { customAppId: id, url: `https://apps.example.test/${id}`, name: args.name };
    },
  };

  const call = (kind) => async (ref, args = {}) => {
    const name = getFunctionName(ref);
    rec.calls.push({ kind, name });
    const h = handlers[name];
    if (!h) {
      rec.missing.add(`${kind} ${name}`);
      return null;
    }
    return h(args);
  };

  return {
    auth: {
      getUserIdentity: async () => ({
        subject: `${teacher._id}|authSessions_eval`,
        tokenIdentifier: `eval|${teacher._id}`,
        issuer: "eval",
      }),
    },
    runQuery: call("query"),
    runMutation: call("mutation"),
    runAction: call("action"),
    scheduler: {
      runAfter: async () => null,
      runAt: async () => null,
    },
    storage: {
      getUrl: async () => null,
      get: async () => null,
    },
  };
}
