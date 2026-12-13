import { describe, expect, it } from "vitest";
import { cellAideRequest, classNoDataAideSeed, nextLevelAideRequest, type MatrixCellLike } from "./competencyDisplay";
import type { Competency } from "@/shared/competencyFrameworks";

const comprehension: Competency = {
  key: "reading_comprehension",
  label: "Reading comprehension",
  evidence: "answers",
  descriptors: {
    0: "Retells a story.",
    1: "Retells with the central message.",
    2: "Recounts stories and determines the central message.",
    3: "Refers to the text explicitly.",
    4: "Draws inferences from the text.",
  },
};

const scored = (level: number): MatrixCellLike => ({
  status: "level",
  level,
  noDataReason: null,
  notElicited: [],
});
const noData: MatrixCellLike = { status: "no_data", level: null, noDataReason: "not_elicited", notElicited: [] };

const hoku = { fullName: "Hoku Makani", enrolledGradeRank: 3 };
const lehua = { fullName: "Lehua Torres", enrolledGradeRank: 4 };

describe("nextLevelAideRequest", () => {
  it("asks for the rest of the grade the level is partway through", () => {
    expect(nextLevelAideRequest({ ...hoku, competency: comprehension, level: 3.5 })).toEqual({
      seed:
        "Hoku Makani (grade 3) is at level 3½ in reading comprehension. " +
        "What grade 3 asks for: Refers to the text explicitly. " +
        "Help me design a short activity that would let them show it, and tell me which other scholars in the class it could cover.",
      caption: "For the rest of grade 3.",
    });
  });

  it("starts the next grade on a whole level, above or below the scholar's own grade", () => {
    expect(nextLevelAideRequest({ ...hoku, competency: comprehension, level: 4 })?.caption).toBe("For the rest of grade 4.");
    expect(nextLevelAideRequest({ ...lehua, competency: comprehension, level: 2 })?.caption).toBe("For the rest of grade 2.");
    expect(nextLevelAideRequest({ ...hoku, competency: comprehension, level: 0.5 })?.caption).toBe(
      "For the rest of kindergarten.",
    );
  });

  it("offers nothing past the last grade the descriptors cover, or without descriptors", () => {
    expect(nextLevelAideRequest({ ...hoku, competency: comprehension, level: 5 })).toBeNull();
    expect(
      nextLevelAideRequest({ ...hoku, competency: { label: "Writing", descriptors: undefined }, level: 3 }),
    ).toBeNull();
  });
});

describe("cellAideRequest", () => {
  it("asks about a scored scholar's next level", () => {
    const request = cellAideRequest({
      competency: comprehension,
      scholar: { ...hoku, cell: scored(3.5) },
      level: 3.5,
      inView: [
        { ...hoku, cell: scored(3.5) },
        { ...lehua, cell: noData },
      ],
    });
    expect(request?.caption).toBe("For the rest of grade 3.");
  });

  it("uses the level it's given, so a teacher's override wins over the cell's", () => {
    const request = cellAideRequest({
      competency: comprehension,
      scholar: { ...hoku, cell: scored(3.5) },
      level: 2,
      inView: [{ ...hoku, cell: scored(3.5) }],
    });
    expect(request?.caption).toBe("For the rest of grade 2.");
  });

  it("asks about everyone in view with no data, together", () => {
    const request = cellAideRequest({
      competency: comprehension,
      scholar: { ...lehua, cell: noData },
      level: null,
      inView: [
        { ...hoku, cell: noData },
        { ...lehua, cell: noData },
        { fullName: "Noa Palakiko", enrolledGradeRank: 2, cell: scored(2) },
      ],
    });
    expect(request).toEqual({
      seed: classNoDataAideSeed({
        label: "Reading comprehension",
        evidence: "answers",
        scholars: [
          { ...hoku, notElicited: [], reason: "not_elicited" },
          { ...lehua, notElicited: [], reason: "not_elicited" },
        ],
      }),
      caption: null,
    });
  });

  it("leaves a teacher-rated part to the teacher unless it still wants Decibel meter takes", () => {
    const accuracy: Competency = { key: "accuracy", label: "Accuracy", evidence: "teacher", scale: "three_step" };
    const unrated: MatrixCellLike = { status: "no_data", level: null, noDataReason: null, notElicited: [], rating: null };
    expect(
      cellAideRequest({ competency: accuracy, scholar: { ...hoku, cell: unrated }, level: null, inView: [{ ...hoku, cell: unrated }] }),
    ).toBeNull();

    const clarity: Competency = { ...accuracy, key: "clarity", label: "Clarity", suggestedFrom: "decibel_meter" };
    const request = cellAideRequest({
      competency: clarity,
      scholar: { ...hoku, cell: unrated },
      level: null,
      inView: [
        { ...hoku, cell: unrated },
        { ...lehua, cell: { ...unrated, rating: "proficient" } },
      ],
    });
    expect(request?.seed).toMatch(/^Hoku Makani \(grade 3\) has no Decibel meter takes yet/);
  });
});
