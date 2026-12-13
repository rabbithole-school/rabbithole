import { describe, expect, it } from "vitest";
import {
  cellWantsTakes,
  classNoDataAideSeed,
  noDataAideSeed,
  ratedByTeacherLine,
  shownSuggestion,
  suggestedCellLabel,
  suggestedText,
} from "./competencyDisplay";
import type { CompetencySuggestion } from "@/convex/competencyScores";

const suggestion = (rating: CompetencySuggestion["rating"], at = 100): CompetencySuggestion => ({
  rating,
  points: [],
  pieces: [],
  at,
});

describe("oral communication suggestions on teacher surfaces", () => {
  it("words the cell and its accessible name", () => {
    expect(suggestedText("in_progress")).toBe("Suggested: In progress");
    expect(suggestedCellLabel({ scholarName: "Kai Kahale", competencyLabel: "Clarity and organization", rating: "developing" })).toBe(
      "Kai Kahale, Clarity and organization: not rated, suggested developing. Show details.",
    );
  });

  it("shows a suggestion while unrated, and once rated keeps its points, flagging one that differs", () => {
    expect(shownSuggestion({ rating: null, rated: null, suggestion: suggestion("proficient") })).toEqual({
      suggestion: suggestion("proficient"),
      rated: false,
      differs: false,
      offer: true,
    });
    const rated = { note: null, byName: null, at: 50 };
    expect(shownSuggestion({ rating: "proficient", rated, suggestion: suggestion("proficient") })).toMatchObject({
      rated: true,
      differs: false,
      offer: false,
    });
    expect(shownSuggestion({ rating: "developing", rated, suggestion: suggestion("proficient", 40) })).toMatchObject({
      differs: true,
      offer: false,
    });
    expect(shownSuggestion({ rating: "developing", rated, suggestion: suggestion("proficient", 60) })).toMatchObject({
      differs: true,
      offer: true,
    });
    expect(shownSuggestion({ rating: null, rated: null, suggestion: null })).toBeNull();
  });

  it("wants takes only while a suggested part has neither a rating nor a suggestion", () => {
    const clarity = { suggestedFrom: "decibel_meter" as const };
    expect(cellWantsTakes(undefined, clarity)).toBe(true);
    expect(cellWantsTakes({ rating: null, suggestedRating: "developing" }, clarity)).toBe(false);
    expect(cellWantsTakes({ rating: "proficient", suggestedRating: null }, clarity)).toBe(false);
    expect(cellWantsTakes(undefined, {})).toBe(false);
  });

  it("asks the aide for a presenting activity on the meter, and never for an unsuggested teacher-rated part", () => {
    const base = { fullName: "Kai Kahale", enrolledGradeRank: null, notElicited: [], reason: "not_rated" as const };
    const seed = noDataAideSeed({ ...base, label: "Clarity and organization", evidence: "teacher", suggestedFrom: "decibel_meter" });
    expect(seed).toContain("Decibel meter");
    expect(seed).toContain("presenting activity");
    expect(noDataAideSeed({ ...base, label: "Listening and responsiveness", evidence: "teacher" })).toBeNull();
    const many = classNoDataAideSeed({
      label: "Expression and delivery",
      evidence: "teacher",
      suggestedFrom: "decibel_meter",
      scholars: [
        { fullName: "Kai Kahale", enrolledGradeRank: null, notElicited: [], reason: "not_rated" },
        { fullName: "Hoku Makani", enrolledGradeRank: null, notElicited: [], reason: "not_rated" },
      ],
    });
    expect(many).toContain("Kai Kahale and Hoku Makani");
    expect(classNoDataAideSeed({ label: "Accuracy", evidence: "teacher", scholars: [base].map((b) => ({ ...b })) })).toBeNull();
  });

  it("names the rated areas on the family page", () => {
    expect(ratedByTeacherLine([])).toBe("");
    expect(ratedByTeacherLine([{ label: "Reading fluency", status: "rated" }])).toBe(" Reading fluency is rated by their teacher.");
    expect(
      ratedByTeacherLine([
        { label: "Reading fluency", status: "rated" },
        { label: "Writing", status: "level" },
        { label: "Oral communication", status: "rated" },
      ]),
    ).toBe(" Reading fluency and oral communication are rated by their teacher.");
  });
});
