import { describe, expect, it } from "vitest";
import {
  MATRIX_SCORE_BATCH,
  MATRIX_STALE_MS,
  alsoNoDataText,
  cellHasLevel,
  cellNoDataReason,
  classNoDataAideSeed,
  matrixCellLabel,
  noDataReasonSentence,
  isScoringPending,
  noDataAideSeed,
  scholarsNeedingScore,
  scholarsToScore,
  scoreButtonLabel,
  scoreConfirmText,
} from "./competencyDisplay";
import { halfStepDelta } from "@/shared/competencyLevels";

const kai = { fullName: "Kai Kahale", enrolledGradeRank: 3, notElicited: [], reason: "not_elicited" as const };
const mele = { fullName: "Mele Akana", enrolledGradeRank: 4, notElicited: ["commas"], reason: "not_elicited" as const };
const noa = { fullName: "Noa Palakiko", enrolledGradeRank: null, notElicited: [], reason: "no_pieces" as const };

describe("classNoDataAideSeed", () => {
  it("reads exactly as the profile seed for one scholar", () => {
    expect(classNoDataAideSeed({ label: "Reading comprehension", evidence: "answers", scholars: [mele] })).toBe(
      noDataAideSeed({ ...mele, label: "Reading comprehension", evidence: "answers" }),
    );
  });

  it("names every scholar and states a shared reason", () => {
    expect(classNoDataAideSeed({ label: "Reading comprehension", evidence: "answers", scholars: [kai, mele] })).toBe(
      "These scholars have no evidence yet for reading comprehension: Kai Kahale and Mele Akana. " +
        "None of their tasks asked for it. Help me design one activity that would let the group show it.",
    );
  });

  it("never seeds the aide for a teacher-rated competency", () => {
    expect(
      classNoDataAideSeed({ label: "Accuracy", evidence: "teacher", scholars: [{ ...kai, reason: "not_rated" as const }] }),
    ).toBeNull();
    expect(classNoDataAideSeed({ label: "Rate", evidence: "teacher", scholars: [kai, mele] })).toBeNull();
  });

  it("drops the reason when the scholars' reasons differ", () => {
    expect(classNoDataAideSeed({ label: "Voice", evidence: "writing", scholars: [kai, mele, noa] })).toBe(
      "These scholars have no evidence yet for voice: Kai Kahale, Mele Akana and Noa Palakiko. " +
        "Help me design one activity that would let the group show it.",
    );
  });
});

describe("halfStepDelta", () => {
  it("prints signed half steps and 0 on grade", () => {
    expect(halfStepDelta(5, 4)).toBe("+1");
    expect(halfStepDelta(4, 4.5)).toBe("−½");
    expect(halfStepDelta(6, 4.4)).toBe("+1½");
    expect(halfStepDelta(4.5, 4.3)).toBe("0");
  });
});

describe("scholarsToScore", () => {
  const now = 100 * MATRIX_STALE_MS;
  it("picks never-scored and week-old scholars, oldest first", () => {
    const picked = scholarsToScore(
      [
        { scholarId: "fresh", lastScoredAt: now - 1000 },
        { scholarId: "old", lastScoredAt: now - MATRIX_STALE_MS - 1 },
        { scholarId: "never", lastScoredAt: null },
      ],
      now,
    );
    expect(picked.map((s) => s.scholarId)).toEqual(["never", "old"]);
  });
  it("picks a scholar scored this week on older ladders", () => {
    const picked = scholarsToScore(
      [
        { scholarId: "fresh", lastScoredAt: now - 1000 },
        { scholarId: "older-ladders", lastScoredAt: now - 2000, outdated: true },
      ],
      now,
    );
    expect(picked.map((s) => s.scholarId)).toEqual(["older-ladders"]);
  });
  it("caps a click at the batch size", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ scholarId: `s${i}`, lastScoredAt: null }));
    expect(scholarsToScore(many, now)).toHaveLength(MATRIX_SCORE_BATCH);
    expect(scholarsNeedingScore(many, now)).toHaveLength(20);
  });
});

describe("scoreConfirmText", () => {
  it("counts scholars", () => {
    expect(scoreConfirmText(9)).toBe("Score 9 scholars? This takes a few minutes.");
    expect(scoreConfirmText(1)).toBe("Score 1 scholar? This takes a few minutes.");
    expect(scoreConfirmText(9, 9)).toBe("Score 9 scholars? This takes a few minutes.");
  });
  it("says when the batch cap leaves scholars for another click", () => {
    expect(scoreConfirmText(12, 13)).toBe(
      "Score 12 of 13 scholars? The rest need another click. This takes a few minutes.",
    );
  });
});

describe("scoreButtonLabel", () => {
  it("offers the rest after a run, and reads Update scores otherwise", () => {
    expect(scoreButtonLabel(13, false)).toBe("Update scores");
    expect(scoreButtonLabel(1, true)).toBe("Score 1 more");
    expect(scoreButtonLabel(0, true)).toBe("Update scores");
  });
});

describe("isScoringPending", () => {
  it("holds until a newer pass lands or five minutes pass", () => {
    expect(isScoringPending(undefined, null, 0)).toBe(false);
    expect(isScoringPending({ at: 1000, baseline: null }, null, 2000)).toBe(true);
    expect(isScoringPending({ at: 1000, baseline: null }, 50, 2000)).toBe(false);
    expect(isScoringPending({ at: 1000, baseline: 500 }, 500, 2000)).toBe(true);
    expect(isScoringPending({ at: 1000, baseline: 500 }, 900, 2000)).toBe(false);
    expect(isScoringPending({ at: 1000, baseline: null }, null, 1000 + 5 * 60 * 1000)).toBe(false);
  });
});

describe("matrix cell panel helpers", () => {
  const row = [
    { id: "k", name: "Kai Kahale", hasLevel: false },
    { id: "m", name: "Mele Akana", hasLevel: true },
    { id: "n", name: "Noa Palakiko", hasLevel: false },
    { id: "l", name: "Lani Keola", hasLevel: false },
  ];

  it("names the other visible scholars with no data, in column order", () => {
    expect(alsoNoDataText(row, "k")).toBe("Also no data for this in view: Noa Palakiko and Lani Keola.");
    expect(alsoNoDataText(row, "m")).toBe("Also no data for this in view: Kai Kahale, Noa Palakiko and Lani Keola.");
  });

  it("says nothing when no one else in view lacks data", () => {
    expect(alsoNoDataText([row[0], row[1]], "k")).toBeNull();
  });

  it("labels a scored cell with its level and distance, and a no-data cell plainly", () => {
    expect(
      matrixCellLabel({ scholarName: "Kai Kahale", competencyLabel: "Conventions", level: 3, gradeEquivalent: 3.5 }),
    ).toBe("Kai Kahale, Conventions: 3, ½ year behind. Show details.");
    expect(
      matrixCellLabel({ scholarName: "Kai Kahale", competencyLabel: "Conventions", level: 4, gradeEquivalent: 4 }),
    ).toBe("Kai Kahale, Conventions: 4, on grade. Show details.");
    expect(
      matrixCellLabel({ scholarName: "Kai Kahale", competencyLabel: "Voice", level: 4.5, gradeEquivalent: null }),
    ).toBe("Kai Kahale, Voice: 4½. Show details.");
    expect(
      matrixCellLabel({ scholarName: "Kai Kahale", competencyLabel: "Voice", level: null, gradeEquivalent: 3 }),
    ).toBe("Kai Kahale, Voice: no data. Show details.");
  });

  it("reads a missing cell as no level, never scored or not measured yet", () => {
    expect(cellHasLevel(undefined)).toBe(false);
    expect(cellHasLevel({ status: "level", level: 3 })).toBe(true);
    expect(cellHasLevel({ status: "level", level: null })).toBe(false);
    expect(cellNoDataReason(undefined, "writing")).toBe("not_scored");
    expect(cellNoDataReason(undefined, "none_yet")).toBe("none_yet");
    expect(cellNoDataReason({ noDataReason: "not_elicited" }, "writing")).toBe("not_elicited");
    expect(cellNoDataReason(undefined, "teacher")).toBe("not_rated");
    expect(noDataReasonSentence("not_rated")).toBe("No teacher has rated this yet.");
    expect(noDataReasonSentence("not_elicited")).toBe("None of their tasks asked for it.");
    expect(noDataReasonSentence(null)).toBe("Their work hasn't been scored yet.");
  });
});
