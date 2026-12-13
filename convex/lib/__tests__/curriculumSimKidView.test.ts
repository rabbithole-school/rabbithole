/**
 * What the SIMULATED KID sees, and in what voice (convex/lib/curriculumSimShared.ts):
 * the kid-only backstory, typing by grade rather than reading level, the
 * "you can only type" rule, the per-activity misconception, and the kid's view
 * of the transcript with tool-call text and private dossier notes stripped.
 * Pure prompt assembly — no model calls.
 */
import { describe, expect, test } from "vitest";
import {
  DEFAULT_CAST,
  buildKidSystem,
  buildProbeAnswerPrompt,
  describeMisconception,
  gradeNumber,
  holdsActivityMisconception,
  kidVisibleTurns,
  toKidMessages,
  typingVoice,
  type SimActivity,
  type SimProfile,
  type SimTurn,
} from "../curriculumSimShared";

const ACTIVITY: SimActivity = {
  title: "Halving Shapes",
  kind: "online",
  systemPrompt: "Guide the scholar to discover what half means.",
  learningGoal: "Understand that half means two equal parts.",
};

const KID: SimProfile = {
  name: "Testo",
  readingLevel: "Grade 4",
  grade: "Grade 2",
  dossier: "Reads ahead of grade; drifts onto tangents.",
  backstory: "Collects facts about lighthouses and types in short lowercase bursts.",
  traits: ["drifts onto tangents"],
};

const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

describe("kid-only backstory", () => {
  test("the kid's system prompt carries the backstory", () => {
    expect(buildKidSystem(KID, ACTIVITY)).toContain(KID.backstory!);
  });

  test("a profile without one gets no backstory line", () => {
    const { backstory: _omit, ...plain } = KID;
    expect(buildKidSystem(plain, ACTIVITY)).not.toContain("More about you");
  });

  test("the probe kid (also the sim kid) carries it too", () => {
    const { system } = buildProbeAnswerPrompt(KID, { stem: "What is half of 8?", answerType: "integer" });
    expect(system).toContain(KID.backstory!);
  });
});

describe("voice by age, not reading level", () => {
  test("gradeNumber reads the labels the cast uses", () => {
    expect(gradeNumber("Kindergarten")).toBe(0);
    expect(gradeNumber("K")).toBe(0);
    expect(gradeNumber("Grade 1")).toBe(1);
    expect(gradeNumber("grade 5")).toBe(5);
    expect(gradeNumber("3rd grade")).toBe(3);
    expect(gradeNumber("2nd")).toBe(2);
    expect(gradeNumber("First grade")).toBe(1);
    expect(gradeNumber("Grade 3 (K-12)")).toBe(3);
    expect(gradeNumber("Kindergarten (second half)")).toBe(0);
    expect(gradeNumber("advanced")).toBeNull();
    expect(gradeNumber(undefined)).toBeNull();
  });

  test("an unreadable grade claims no age and doesn't borrow the reading level's", () => {
    const sys = buildKidSystem({ ...KID, grade: "Year Two" }, ACTIVITY);
    expect(sys).toMatch(/You're in Year Two and read at about a Grade 4 level/);
    expect(sys).not.toMatch(/You're nine/);
    expect(sys).toMatch(/You're eight/); // the Grade 3 default
  });

  test("past fifth grade the age keeps counting", () => {
    expect(typingVoice({ grade: "Grade 7", readingLevel: "Grade 7" }).age).toBe(12);
  });

  test("a 2nd grader reading at Grade 4 types like a 7-year-old", () => {
    const sys = buildKidSystem(KID, ACTIVITY);
    expect(sys).toContain(typingVoice({ grade: "Grade 2", readingLevel: "Grade 4" }).line);
    expect(sys).toMatch(/You're seven/);
    expect(sys).toMatch(/more than about 20 words in one turn/);
    expect(sys).toMatch(/You're in Grade 2 \(about 7 years old\)/);
    // The old reading-level branch ("You're older: it's fine to ramble") is gone.
    expect(sys).not.toMatch(/ramble/i);
  });

  test("the word ceiling rises with grade", () => {
    const ceilings = ["Kindergarten", "Grade 1", "Grade 2", "Grade 3", "Grade 4", "Grade 5"].map(
      (grade) => typingVoice({ grade, readingLevel: grade }).maxWords,
    );
    expect([...ceilings].sort((a, b) => a - b)).toEqual(ceilings);
    expect(new Set(ceilings).size).toBe(ceilings.length);
  });

  test("an older profile with no grade falls back to readingLevel", () => {
    const { grade: _omit, ...legacy } = KID;
    const sys = buildKidSystem(legacy, ACTIVITY);
    expect(sys).toMatch(/You're nine/);
    expect(sys).toMatch(/Reading\/grade level: Grade 4/);
  });

  test("the profile wins over the voice guide", () => {
    expect(buildKidSystem(KID, ACTIVITY)).toMatch(/WHO YOU ARE wins over everything in this section/);
  });
});

describe("the sim kid can only type", () => {
  const sys = buildKidSystem(KID, ACTIVITY);

  test("no folding, cutting or pointing, and never claiming to have done it", () => {
    expect(sys).toMatch(/You can ONLY type/);
    expect(sys).toMatch(/can't fold, cut, draw/);
    expect(sys).toMatch(/Never say you did it/);
  });

  test("no describing pictures it can't see", () => {
    expect(sys).toMatch(/can't see pictures or widgets/);
  });
});

describe("per-activity misconception", () => {
  const WRONG = "any two pieces are halves, even if one is bigger";

  test("a named holder gets it, with the persistence rule", () => {
    const sys = buildKidSystem(KID, {
      ...ACTIVITY,
      misconception: { text: WRONG, heldBy: ["testo"] },
    });
    expect(sys).toContain(WRONG);
    expect(sys).toMatch(/does NOT change your mind/);
  });

  test("a kid who isn't named doesn't", () => {
    const activity = { ...ACTIVITY, misconception: { text: WRONG, heldBy: ["Someone"] } };
    expect(holdsActivityMisconception(KID, activity)).toBe(false);
    expect(buildKidSystem(KID, activity)).not.toContain(WRONG);
  });

  test("no heldBy means every kid holds it", () => {
    expect(holdsActivityMisconception(KID, { ...ACTIVITY, misconception: { text: WRONG } })).toBe(true);
    expect(
      holdsActivityMisconception(KID, { ...ACTIVITY, misconception: { text: WRONG, heldBy: [] } }),
    ).toBe(true);
  });

  test("an activity without one leaves the prompt alone", () => {
    expect(buildKidSystem(KID, ACTIVITY)).not.toMatch(/WRONG IDEA YOU HOLD/);
    expect(holdsActivityMisconception(KID, { ...ACTIVITY, misconception: { text: "  " } })).toBe(false);
  });
});

describe("the kid's view of the transcript", () => {
  const DOSSIER_NOTE = "Strong verbal confidence, jumps to answers fast.";
  const turns: SimTurn[] = [
    { role: "tutor", content: "Pick a shape. Which one would you split?" },
    { role: "scholar", content: "a circle" },
    {
      role: "tutor",
      content: `How would you cut it so it's fair?\n\n<function_calls>\n<invoke name="update_dossier">\n<parameter name="content">Strengths:\n- ${DOSSIER_NOTE}</parameter>\n</invoke>\n</function_calls>`,
    },
    { role: "scholar", content: "down the middle" },
    {
      role: "tutor",
      content: `<invoke name="update_dossier"><parameter name="content">- ${DOSSIER_NOTE}</parameter></invoke>`,
    },
  ];

  test("drops the tutor's private dossier notes, marker and all", () => {
    const view = kidVisibleTurns(turns);
    const text = view.map((t) => t.content).join("\n");
    expect(text).not.toContain(DOSSIER_NOTE);
    expect(text).not.toMatch(/update_dossier|<invoke|<parameter/);
    expect(view[2].content).toBe("How would you cut it so it's fair?");
  });

  test("a turn that was only a private note becomes an ellipsis, not empty", () => {
    expect(kidVisibleTurns(turns)[4].content).toBe("…");
    expect(kidVisibleTurns([{ role: "scholar", content: "  " }])[0].content).toBe("…");
  });

  test("leaves the kid's own turns and the stored transcript untouched", () => {
    const view = kidVisibleTurns(turns);
    expect(view[1]).toEqual(turns[1]);
    expect(turns[2].content).toContain(DOSSIER_NOTE);
  });

  test("toKidMessages puts the tutor on the user side, starting with a user turn", () => {
    const msgs = toKidMessages(turns);
    expect(msgs[0].role).toBe("user");
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(msgs.map((m) => m.content).join("\n")).not.toContain(DOSSIER_NOTE);
  });

  test("the post-probe transcript is the kid's view too", () => {
    const { user } = buildProbeAnswerPrompt(
      KID,
      { stem: "Is this half?", answerType: "text" },
      { activityTitle: ACTIVITY.title, transcript: turns },
    );
    expect(user).not.toContain(DOSSIER_NOTE);
  });
});

describe("DEFAULT_CAST — rebuilt with the profile builder", () => {
  // The school's positioning: strengths-based, no deficit or diagnostic framing,
  // no scores or demographics (see the builder prompt in
  // evals/curriculum-sim/lib/profileBuilder.ts).
  const BANNED =
    /\b(?:weak|shaky|struggl\w*|gives? up quickly|disorder|diagnos\w*|twice[- ]exceptional|2e|adhd|autis\w*|dyslex\w*|iq|test scores?|ethnic\w*|race|religio\w*|income|low[- ]income)\b/i;

  test("every member has a grade, a short tutor dossier and a kid-only backstory", () => {
    for (const p of DEFAULT_CAST) {
      expect(gradeNumber(p.grade), p.name).not.toBeNull();
      expect(wordCount(p.dossier), p.name).toBeLessThanOrEqual(75);
      expect(p.backstory?.trim().length ?? 0, p.name).toBeGreaterThan(100);
      expect(p.traits.length, p.name).toBeGreaterThanOrEqual(5);
    }
  });

  test("grades span kindergarten to fifth grade", () => {
    const grades = new Set(DEFAULT_CAST.map((p) => gradeNumber(p.grade)));
    expect(grades.has(0)).toBe(true);
    expect(grades.has(5)).toBe(true);
  });

  test("no deficit, diagnostic or demographic language", () => {
    for (const p of DEFAULT_CAST) {
      const text = [p.dossier, p.backstory ?? "", ...p.traits].join(" ");
      expect(text.match(BANNED)?.[0] ?? null, p.name).toBeNull();
    }
  });

  test("the tutor-facing dossier never names the scripted bug", () => {
    for (const p of DEFAULT_CAST.filter((m) => m.misconception)) {
      expect(p.dossier).not.toContain(describeMisconception(p.misconception!.pattern));
      expect(p.dossier).not.toMatch(/carry|carries|carried/i);
    }
  });
});
