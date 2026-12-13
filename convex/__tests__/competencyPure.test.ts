// Pure rules behind competency scoring: the framework's integrity, half-grade
// arithmetic, the writing roll-up, evidence qualification and caps, and the
// prompts' load-bearing rules.

import { describe, expect, test } from "vitest";
import {
  COMPETENCY_RATINGS,
  DESCRIPTOR_MAX_GRADE,
  DESCRIPTOR_MIN_GRADE,
  HUMANITIES,
  SCIENCE,
  childrenOf,
  competencyRatingLabel,
  isCompetencyRating,
  isModelScored,
  isTeacherRated,
  scoredCompetencies,
} from "../../shared/competencyFrameworks";
import {
  effectiveLevel,
  isHalfGrade,
  medianHalfGrade,
  medianRunIndex,
  ratingSummary,
  rollupLevel,
  toHalfGrade,
} from "../../shared/competencyLevels";
import {
  MAX_ANSWER_SESSIONS,
  MAX_PIECE_CHARS,
  MAX_WRITING_PIECES,
  TRUNCATION_MARKER,
  countSentences,
  countWords,
  evidenceHash,
  fitForConventions,
  mayEvidence,
  notTypedByChildFor,
  plainWritingText,
  qualifiesAsAnswer,
  qualifiesAsScan,
  qualifiesAsWriting,
  scanPieceTitle,
  selectPieces,
  type AnswerTurn,
  type WritingCandidate,
} from "../lib/competencyEvidence";
import {
  OWN_THINKING_RULE,
  TASK_FIT_RULE,
  buildFitSystemPrompt,
  buildFitUserMessage,
  buildPlacementSystemPrompt,
  buildPlacementUserMessage,
  parseFitReply,
  parsePlacementReply,
  placementRubricText,
} from "../lib/competencyPrompts";
import { WRITING_EXEMPLARS } from "../lib/writingExemplars";

const SENTENCE = "The turtle swam slowly across the warm blue lagoon today.";
const essay = (sentences: number) => Array.from({ length: sentences }, () => SENTENCE).join(" ");

function candidate(over: Partial<WritingCandidate> = {}): WritingCandidate {
  return {
    kind: "writing",
    refId: "art1",
    title: "Turtles",
    date: 1000,
    text: essay(7),
    ...over,
  };
}

const answer = (at: number, words = 20): AnswerTurn => ({
  question: "What did the character want?",
  answer: Array.from({ length: words }, () => "word").join(" "),
  at,
});

describe("the humanities framework", () => {
  test("keys are unique and every parent exists", () => {
    const keys = HUMANITIES.competencies.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const c of HUMANITIES.competencies) {
      if (c.parent) expect(keys).toContain(c.parent);
    }
  });

  test("every scored competency has descriptors for K through 8", () => {
    const scored = scoredCompetencies(HUMANITIES);
    expect(scored.map((c) => c.key)).toEqual([
      "reading_comprehension",
      "ideas",
      "organization",
      "voice",
      "word_choice",
      "sentence_fluency",
      "conventions",
      "ct_analysis",
      "ct_evaluation",
      "ct_inference",
    ]);
    for (const c of scored) {
      for (let g = DESCRIPTOR_MIN_GRADE; g <= DESCRIPTOR_MAX_GRADE; g++) {
        expect(c.descriptors?.[g], `${c.key} grade ${g}`).toBeTruthy();
      }
    }
  });

  test("writing has six children and none_yet competencies have no descriptors", () => {
    expect(childrenOf(HUMANITIES, "oral_communication").map((c) => c.key)).toEqual([
      "oral_clarity",
      "oral_delivery",
      "oral_listening",
    ]);
    expect(childrenOf(HUMANITIES, "writing")).toHaveLength(6);
    for (const c of HUMANITIES.competencies.filter((x) => x.evidence === "none_yet")) {
      expect(c.descriptors).toBeUndefined();
    }
    expect(HUMANITIES.competencies.filter((c) => c.evidence === "none_yet").map((c) => c.key)).toEqual([
      "research_inquiry",
    ]);
  });

  test("every graded parent states its roll-up rule, within its child count", () => {
    for (const parent of HUMANITIES.competencies) {
      const children = childrenOf(HUMANITIES, parent.key);
      if (children.length === 0 || isTeacherRated(parent)) {
        expect(parent.rollupMin, parent.key).toBeUndefined();
        continue;
      }
      expect(parent.rollupMin, parent.key).toBeGreaterThanOrEqual(1);
      expect(parent.rollupMin!, parent.key).toBeLessThanOrEqual(children.length);
    }
    expect(HUMANITIES.competencies.find((c) => c.key === "writing")?.rollupMin).toBe(4);
  });

  test("critical thinking: three reasoning-scored parts, rolling up from two, each with the writing caveat", () => {
    const parent = HUMANITIES.competencies.find((c) => c.key === "critical_thinking")!;
    expect(parent.evidence).toBe("reasoning");
    expect(parent.rollupMin).toBe(2);
    expect(isModelScored(parent)).toBe(false);
    const parts = childrenOf(HUMANITIES, "critical_thinking");
    expect(parts.map((c) => [c.key, c.label])).toEqual([
      ["ct_analysis", "Analysis"],
      ["ct_evaluation", "Evaluation"],
      ["ct_inference", "Inference and reasoning"],
    ]);
    for (const c of [parent, ...parts]) {
      expect(c.note?.teacher).toBe(
        "This tends to move with the writing level, because both are read from the same work. Change it if you see different in class.",
      );
      expect(c.note?.family).toBe("This tends to move with the writing level, because both come from the same work.");
    }
    for (const c of parts) {
      expect(c.evidence).toBe("reasoning");
      expect(isModelScored(c)).toBe(true);
      expect(c.ownSpellingOnly).toBeUndefined();
      expect(c.standards).toBeTruthy();
    }
    // Evaluation is often never asked for: its fit-check line says so.
    expect(parts[1].fitGuidance).toMatch(/judge a claim, a source or an argument/);
    expect(parts[1].fitGuidance).toMatch(/not elicited/);
  });
});

describe("the science framework", () => {
  test("five categories in Carl's order, keys apart from the humanities ones", () => {
    expect(SCIENCE.competencies.map((c) => c.key)).toEqual([
      "sci_analysis",
      "sci_systems",
      "sci_inquiry",
      "sci_communication",
      "sci_application",
    ]);
    const humanities = new Set(HUMANITIES.competencies.map((c) => c.key));
    for (const c of SCIENCE.competencies) {
      expect(humanities.has(c.key)).toBe(false);
      expect(c.parent).toBeUndefined();
    }
    expect(SCIENCE.standardsName).toBe("NGSS");
    expect(SCIENCE.evidenceScope).toBe("science");
  });

  test("all five categories are model-scored from reasoning, with a ladder for K through 8 and fit guidance", () => {
    const scored = scoredCompetencies(SCIENCE);
    expect(scored.map((c) => c.key)).toEqual([
      "sci_analysis",
      "sci_systems",
      "sci_inquiry",
      "sci_communication",
      "sci_application",
    ]);
    for (const c of scored) {
      expect(c.evidence).toBe("reasoning");
      expect(c.standards).toMatch(/NGSS/);
      expect(c.fitGuidance).toBeTruthy();
      for (let g = DESCRIPTOR_MIN_GRADE; g <= DESCRIPTOR_MAX_GRADE; g++) expect(c.descriptors?.[g]).toBeTruthy();
    }
  });

  test("the placement prompt names the framework's standards, and Common Core by default", () => {
    expect(buildPlacementSystemPrompt()).toBe(buildPlacementSystemPrompt("Common Core"));
    expect(buildPlacementSystemPrompt()).toContain("on the Common Core grade scale");
    expect(buildPlacementSystemPrompt("NGSS")).toContain("on the NGSS grade scale");
    expect(buildPlacementSystemPrompt("NGSS")).not.toContain("Common Core");
  });
});

describe("reading fluency, rated by teachers", () => {
  test("has four teacher-rated three-step children, in order, each with a description", () => {
    const parts = childrenOf(HUMANITIES, "reading_fluency");
    expect(parts.map((c) => [c.key, c.label])).toEqual([
      ["fluency_accuracy", "Accuracy"],
      ["fluency_automaticity", "Automaticity"],
      ["fluency_rate", "Rate"],
      ["fluency_prosody", "Prosody"],
    ]);
    for (const c of [HUMANITIES.competencies.find((x) => x.key === "reading_fluency")!, ...parts]) {
      expect(c).toMatchObject({ evidence: "teacher", scale: "three_step" });
      expect(isTeacherRated(c)).toBe(true);
      expect(isModelScored(c)).toBe(false);
      expect(c.descriptors).toBeUndefined();
    }
    for (const c of parts) expect(c.description?.trim()).toBeTruthy();
  });

  test("the scale is three ordered values with their words", () => {
    expect(COMPETENCY_RATINGS.map((r) => [r.value, r.label])).toEqual([
      ["developing", "Developing"],
      ["in_progress", "In progress"],
      ["proficient", "Proficient"],
    ]);
    expect(isCompetencyRating("proficient")).toBe(true);
    expect(isCompetencyRating("advanced")).toBe(false);
    expect(competencyRatingLabel("in_progress")).toBe("In progress");
  });

  test("the scorer never sends them to a model", () => {
    const keys = ["reading_fluency", "fluency_accuracy", "fluency_automaticity", "fluency_rate", "fluency_prosody"];
    for (const c of scoredCompetencies(HUMANITIES)) expect(keys).not.toContain(c.key);
    const message = buildFitUserMessage(HUMANITIES, []);
    for (const key of keys) expect(message).not.toContain(key);
    for (const prompt of [buildFitSystemPrompt(), buildPlacementSystemPrompt()]) {
      expect(prompt).not.toMatch(/prosody|automaticity/i);
    }
    // A fit reply naming one is dropped like any unknown competency.
    const fit = parseFitReply({ competencies: [{ key: "fluency_rate", fitPieceIds: [], notElicited: [] }] }, HUMANITIES, []);
    expect(fit?.fit).not.toHaveProperty("fluency_rate");
  });

  test("the summary counts rated and proficient parts", () => {
    expect(ratingSummary([null, null, null, null])).toEqual({ rated: 0, proficient: 0, total: 4 });
    expect(ratingSummary(["proficient", "developing", null, "proficient"])).toEqual({ rated: 3, proficient: 2, total: 4 });
    expect(ratingSummary(["in_progress", undefined])).toEqual({ rated: 1, proficient: 0, total: 2 });
  });
});

describe("half-grade arithmetic", () => {
  test("rounds and clamps to the scale", () => {
    expect(toHalfGrade(3.3)).toBe(3.5);
    expect(toHalfGrade(3.2)).toBe(3);
    expect(toHalfGrade(-1)).toBe(0);
    expect(toHalfGrade(12)).toBe(9);
    expect(isHalfGrade(4.5)).toBe(true);
    expect(isHalfGrade(4.25)).toBe(false);
    expect(isHalfGrade(9.5)).toBe(false);
  });

  test("median of runs, odd and even", () => {
    expect(medianHalfGrade([5, 3.5, 4])).toBe(4);
    expect(medianHalfGrade([3, 3.5])).toBe(3.5);
    expect(medianHalfGrade([])).toBeNull();
    expect(medianRunIndex([5, 3.5, 4])).toBe(2);
  });

  test("writing rolls up only with at least four measured children", () => {
    expect(rollupLevel([4, 5, null, 4.5, null, null], 4)).toBeNull();
    expect(rollupLevel([4, 5, 4.5, 4, null, null], 4)).toBe(4.5);
    expect(rollupLevel([4, 4, 4, 5], 4)).toBe(4.5); // 4.25 → 4.5
  });

  test("critical thinking rolls up from two of its three parts", () => {
    expect(rollupLevel([null, null, null], 2)).toBeNull();
    expect(rollupLevel([4, null, null], 2)).toBeNull();
    expect(rollupLevel([4, null, 5], 2)).toBe(4.5);
    expect(rollupLevel([4, 4.5, 5], 2)).toBe(4.5);
    expect(rollupLevel([], 0)).toBeNull();
  });

  test("an override wins", () => {
    expect(effectiveLevel({ level: 4, override: { level: 6 } })).toBe(6);
    expect(effectiveLevel({ level: 4 })).toBe(4);
    expect(effectiveLevel({})).toBeNull();
  });
});

describe("evidence qualification", () => {
  test("counts words and sentences, including unpunctuated lines", () => {
    expect(countWords("I can't stop — really!")).toBe(4);
    expect(countSentences("one two three\nfour five six\nseven eight")).toBe(3);
    expect(countSentences(essay(5))).toBe(5);
  });

  test("writing needs five sentences and sixty words", () => {
    expect(qualifiesAsWriting(essay(5))).toBe(false); // 50 words
    expect(qualifiesAsWriting(essay(6))).toBe(true);
    expect(qualifiesAsWriting(Array.from({ length: 70 }, () => "word").join(" ") + ".")).toBe(false);
    expect(qualifiesAsWriting(`{"a": "${essay(8)}"}`)).toBe(false);
    expect(qualifiesAsScan(Array.from({ length: 60 }, () => "word").join(" "))).toBe(true);
    expect(qualifiesAsAnswer("too short to count here")).toBe(false);
  });

  test("strips HTML to text with block breaks", () => {
    expect(plainWritingText("<p>One &amp; two.</p><p>Three</p>")).toBe("One & two.\n Three");
  });

  test("dedupes, filters, orders newest first and caps writing", () => {
    const writing = [
      candidate({ refId: "a", date: 1 }),
      candidate({ refId: "a", date: 1 }),
      candidate({ refId: "short", text: "Too short." }),
      candidate({ refId: "d1", kind: "submitted", date: 5, coversRefIds: ["a"] }),
      ...Array.from({ length: 20 }, (_, i) => candidate({ refId: `n${i}`, date: 100 + i })),
    ];
    const pieces = selectPieces({ writing, answerSessions: [] });
    expect(pieces).toHaveLength(MAX_WRITING_PIECES);
    expect(pieces[0]).toMatchObject({ id: "W1", refId: "n19" });
    expect(pieces.map((p) => p.refId)).not.toContain("a");
    expect(pieces.map((p) => p.refId)).not.toContain("short");
  });

  test("truncates long pieces with a marker", () => {
    const [piece] = selectPieces({
      writing: [candidate({ text: essay(200) })],
      answerSessions: [],
    });
    expect(piece.truncated).toBe(true);
    expect(piece.text.endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(piece.text.length).toBeLessThanOrEqual(MAX_PIECE_CHARS + TRUNCATION_MARKER.length);
    expect(piece.contentLength).toBe(essay(200).length);
  });

  test("answers need three qualifying turns per session, capped by session", () => {
    const sessions = Array.from({ length: 15 }, (_, i) => ({
      refId: `s${i}`,
      title: "Reading",
      turns: [answer(i * 10 + 1), answer(i * 10 + 2), answer(i * 10 + 3)],
    }));
    sessions.push({ refId: "thin", title: "Thin", turns: [answer(9000), answer(9001), answer(9002, 5)] });
    const pieces = selectPieces({ writing: [], answerSessions: sessions });
    expect(pieces).toHaveLength(MAX_ANSWER_SESSIONS);
    expect(pieces[0]).toMatchObject({ id: "A1", kind: "answers", refId: "s14" });
    expect(pieces[0].text).toContain("Q1 (tutor): What did the character want?");
    expect(pieces.map((p) => p.refId)).not.toContain("thin");
  });

  test("the hash ignores order and changes with content", () => {
    const a = { kind: "writing" as const, refId: "x", contentLength: 10 };
    const b = { kind: "scan" as const, refId: "y", contentLength: 20, revision: 3 };
    expect(evidenceHash([a, b])).toBe(evidenceHash([b, a]));
    expect(evidenceHash([a, b])).not.toBe(evidenceHash([a, { ...b, revision: 4 }]));
  });

  test("the hash changes when a piece becomes dictated", () => {
    const a = { kind: "writing" as const, refId: "x", contentLength: 10 };
    expect(evidenceHash([a])).not.toBe(evidenceHash([{ ...a, notTypedByChild: "dictated" as const }]));
    expect(evidenceHash([{ ...a, notTypedByChild: "tutor" as const }])).not.toBe(
      evidenceHash([{ ...a, notTypedByChild: "dictated" as const }]),
    );
  });

  test("a voice write mode marks typed pieces dictated; tutor transcription wins", () => {
    expect(notTypedByChildFor({ tutorTranscribed: false, dictates: false })).toBeUndefined();
    expect(notTypedByChildFor({ tutorTranscribed: false, dictates: true })).toBe("dictated");
    expect(notTypedByChildFor({ tutorTranscribed: true, dictates: true })).toBe("tutor");
    expect(notTypedByChildFor({ tutorTranscribed: true, dictates: false })).toBe("tutor");
  });

  test("only typed-by-the-child writing and scans are fit for conventions", () => {
    expect(fitForConventions({ kind: "writing" })).toBe(true);
    expect(fitForConventions({ kind: "scan" })).toBe(true);
    expect(fitForConventions({ kind: "writing", notTypedByChild: "dictated" })).toBe(false);
    expect(fitForConventions({ kind: "submitted", notTypedByChild: "tutor" })).toBe(false);
    expect(fitForConventions({ kind: "answers" })).toBe(false);
  });

  test("a scan is titled by its label, then its printed heading, then its title", () => {
    const title = "Worksheet on rounding and telling time";
    expect(scanPieceTitle({ label: "Week 3 check", documentHeading: "Practice Test 1", title })).toBe("Week 3 check");
    expect(scanPieceTitle({ documentHeading: "Practice Test 1", title })).toBe("Practice Test 1");
    expect(scanPieceTitle({ title })).toBe(title);
    // "" is how a page with no printed heading is stored; it must not win.
    expect(scanPieceTitle({ documentHeading: "", title })).toBe(title);
    expect(scanPieceTitle({ label: "  ", documentHeading: " ", title })).toBe(title);
  });
});

describe("prompts", () => {
  const pieces = selectPieces({
    writing: [
      candidate({ refId: "a", date: 4, notTypedByChild: "tutor" }),
      candidate({ refId: "b", date: 3, kind: "scan" }),
      candidate({ refId: "c", date: 2, notTypedByChild: "dictated" }),
      candidate({ refId: "d", date: 1 }),
    ],
    answerSessions: [
      { refId: "s1", title: "Reading", turns: [answer(1), answer(2), answer(3)] },
    ],
  });

  test("both prompts state the task-fit and own-thinking rules and never name a school", () => {
    expect(OWN_THINKING_RULE).toBe(
      "Credit only thinking the child supplied. A conclusion the tutor's question already contained, or one the child merely agreed to, is not evidence of what the child understands or can reason out.",
    );
    for (const prompt of [buildFitSystemPrompt(), buildPlacementSystemPrompt()]) {
      expect(prompt).toContain(TASK_FIT_RULE);
      expect(prompt).toContain(OWN_THINKING_RULE);
      expect(prompt).not.toMatch(/rabbithole/i);
    }
  });

  test("the placement message carries every descriptor and marks the pieces", () => {
    const ideas = HUMANITIES.competencies.find((c) => c.key === "ideas")!;
    const message = buildPlacementUserMessage(ideas, pieces);
    for (let g = 0; g <= 8; g++) expect(message).toContain(ideas.descriptors![g]);
    expect(message).toMatch(/## W1 — WRITING BOX, TUTOR-TRANSCRIBED/);
    expect(message).toMatch(/## W3 — WRITING BOX, DICTATED/);
    expect(message).toMatch(/## W4 — WRITING BOX — /);
    expect(message).toContain("SCAN");
    expect(buildFitUserMessage(HUMANITIES, pieces)).toContain("conventions");
  });

  test("each ladder line opens with the level meeting its grade earns (grade N reads N + 1)", () => {
    const ideas = HUMANITIES.competencies.find((c) => c.key === "ideas")!;
    const message = buildPlacementUserMessage(ideas, pieces);
    expect(message).toContain(`- 1.0 = meets kindergarten: ${ideas.descriptors![0]}`);
    expect(message).toContain(`- 5.0 = meets grade 4: ${ideas.descriptors![4]}`);
    expect(message).toContain(`- 9.0 = meets grade 8: ${ideas.descriptors![8]}`);
    // The bare-grade labels made the model add the one itself.
    expect(message).not.toMatch(/^- \d:/m);
    expect(message).not.toMatch(/^- K:/m);
  });

  test("writing traits see one example per grade, between the ladder and the child's work", () => {
    expect(WRITING_EXEMPLARS.map((e) => e.grade)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    const traits = HUMANITIES.competencies.filter((c) => c.parent === "writing");
    expect(traits.map((c) => c.key)).toEqual([
      "ideas",
      "organization",
      "voice",
      "word_choice",
      "sentence_fluency",
      "conventions",
    ]);
    for (const trait of traits) {
      const message = buildPlacementUserMessage(trait, pieces);
      const ladder = message.indexOf("# Each level");
      const examples = message.indexOf("# Examples: writing that meets each grade");
      const work = message.indexOf("# The child's work");
      expect(ladder).toBeGreaterThanOrEqual(0);
      expect(examples).toBeGreaterThan(ladder);
      expect(work).toBeGreaterThan(examples);
      expect(message).toContain("## 1.0 = meets kindergarten — narrative");
      expect(message).toContain("## 9.0 = meets grade 8 — narrative");
      for (const e of WRITING_EXEMPLARS) expect(message).toContain(e.text);
    }
  });

  test("no other competency sees the writing examples, and only the writing traits' rubric changes", () => {
    const others = HUMANITIES.competencies.filter((c) => c.parent !== "writing" && c.descriptors);
    expect(others.length).toBeGreaterThan(0);
    for (const c of others) {
      expect(buildPlacementUserMessage(c, pieces)).not.toContain("# Examples:");
      expect(placementRubricText(c)).not.toContain(WRITING_EXEMPLARS[4].text);
    }
    const ideas = HUMANITIES.competencies.find((c) => c.key === "ideas")!;
    expect(placementRubricText(ideas)).toContain(WRITING_EXEMPLARS[4].text);
  });

  test("both prompts name both not-typed labels in the source rules", () => {
    for (const prompt of [buildFitSystemPrompt(), buildPlacementSystemPrompt()]) {
      expect(prompt).toContain("TUTOR-TRANSCRIBED");
      expect(prompt).toContain("DICTATED");
    }
  });

  test("the fit reply drops unknown ids, and pieces the child didn't type or answers for conventions", () => {
    const fit = parseFitReply(
      {
        competencies: [
          { key: "conventions", fitPieceIds: ["W1", "W2", "W3", "W4", "A1", "W9"], notElicited: [] },
          { key: "ideas", fitPieceIds: ["W1", "W1", "W3"], notElicited: [" quoting a source "] },
          { key: "nonsense", fitPieceIds: ["W1"], notElicited: [] },
        ],
      },
      HUMANITIES,
      pieces,
    );
    expect(fit?.fit.conventions).toEqual(["W2", "W4"]);
    expect(fit?.fit.ideas).toEqual(["W1", "W3"]);
    expect(fit?.notElicited.ideas).toEqual(["quoting a source"]);
    expect(fit?.fit.voice).toEqual([]);
    expect(parseFitReply(null, HUMANITIES, pieces)).toBeNull();
  });

  test("the fit check reads where critical thinking draws from, and Evaluation's elicitation rule", () => {
    const message = buildFitUserMessage(HUMANITIES, pieces);
    for (const key of ["ct_analysis", "ct_evaluation", "ct_inference"]) expect(message).toContain(`- ${key} (`);
    expect(message).toContain("Draws on the child's reasoning wherever it shows");
    const evaluation = HUMANITIES.competencies.find((c) => c.key === "ct_evaluation")!;
    expect(message).toContain(evaluation.fitGuidance!);
  });

  test("critical thinking may rest on any piece, dictated, tutor-transcribed and answers included", () => {
    const fit = parseFitReply(
      {
        competencies: [
          { key: "ct_inference", fitPieceIds: ["W1", "W2", "W3", "W4", "A1"], notElicited: [] },
          { key: "ct_evaluation", fitPieceIds: [], notElicited: ["judging a source"] },
          { key: "conventions", fitPieceIds: ["W1", "W3", "A1", "W4"], notElicited: [] },
        ],
      },
      HUMANITIES,
      pieces,
    );
    expect(fit?.fit.ct_inference).toEqual(["W1", "W2", "W3", "W4", "A1"]);
    expect(fit?.fit.ct_evaluation).toEqual([]);
    expect(fit?.notElicited.ct_evaluation).toEqual(["judging a source"]);
    expect(fit?.fit.conventions).toEqual(["W4"]);
    const inference = HUMANITIES.competencies.find((c) => c.key === "ct_inference")!;
    const conventions = HUMANITIES.competencies.find((c) => c.key === "conventions")!;
    for (const piece of pieces) expect(mayEvidence(inference, piece)).toBe(true);
    expect(pieces.filter((p) => mayEvidence(conventions, p)).map((p) => p.id)).toEqual(["W2", "W4"]);
  });

  test("a placement reply is rounded, clamped and ordered", () => {
    expect(
      parsePlacementReply({ level: 4.3, low: 5, high: 3, strengths: [], weaknesses: [], rationale: "ok" }),
    ).toMatchObject({ level: 4.5, low: 4.5, high: 4.5 });
    expect(parsePlacementReply({ level: "five" })).toBeNull();
  });
});
