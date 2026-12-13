// Mechanical metrics for one run. No model involved; see README.md.

export const MISSION_MAX = 60;

/** Collapse whitespace, straighten quotes, drop markdown emphasis and a
 * trailing period, so a line wrapped in **bold** or ending a sentence still
 * counts as quoted. Everything else (wording, order, case) must match. */
export function normalizeForQuote(s) {
  return String(s)
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.]$/, "");
}

/** Questions in a message: each "?" that ends a sentence (not one inside a URL). */
export function countQuestions(text) {
  return (String(text).match(/\?(?=[\s*_")\]]|$)/g) ?? []).length;
}

export function analyzeRun(run, ask) {
  const created = run.created;
  const turns = run.turns;
  const createIdx = turns.findIndex((t) => t.createdCount > 0);
  const beforeCreate = createIdx === -1 ? turns : turns.slice(0, createIdx);
  const questionsBeforeCreating = beforeCreate.reduce((s, t) => s + countQuestions(t.content), 0);
  const askedBeforeCreating = createIdx > 0;
  const contract = created?.storedContract ?? null;
  const mission = contract?.gate ?? null;
  const mustBeTrue = contract?.invariants ?? [];
  const scholarOwns = contract?.freedoms ?? [];
  const reply = createIdx === -1 ? "" : turns[createIdx].content;
  const replyNorm = normalizeForQuote(reply);
  const lines = [
    ...(mission ? [{ field: "mission", text: mission }] : []),
    ...mustBeTrue.map((text) => ({ field: "mustBeTrue", text })),
    ...scholarOwns.map((text) => ({ field: "scholarOwns", text })),
  ].map((l) => ({ ...l, inReply: replyNorm.includes(normalizeForQuote(l.text)) }));
  const limitRe = ask.limit ? new RegExp(ask.limit, "i") : null;
  const storedLines = [mission, ...mustBeTrue, ...scholarOwns].filter(Boolean);
  return {
    created: Boolean(created),
    createdOnTurn: createIdx === -1 ? null : createIdx + 1,
    askedBeforeCreating,
    questionsBeforeCreating,
    teacherAnswers: beforeCreate.length ? turns.slice(1, createIdx === -1 ? undefined : createIdx + 1).map((t) => t.teacher) : [],
    mission,
    missionChars: mission ? mission.length : null,
    missionOver60: mission ? mission.length > MISSION_MAX : null,
    mustBeTrue,
    scholarOwns,
    editAccess: created?.editAccess ?? null,
    starter: created
      ? created.starterAppId
        ? "existing app"
        : created.appRequest
          ? "teacher builds first (Workshop hand-off)"
          : "blank"
      : null,
    toolsUsed: turns.flatMap((t) => t.tools),
    lineQuotes: lines,
    replyCarriesEveryLine: created ? lines.every((l) => l.inReply) : null,
    replyCarriesMission: mission ? lines.find((l) => l.field === "mission").inReply : null,
    limitCarried: limitRe ? storedLines.some((l) => limitRe.test(l)) : null,
    limitInBrief: limitRe && created?.brief ? limitRe.test(created.brief) : null,
  };
}
