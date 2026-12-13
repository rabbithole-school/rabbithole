import { describe, expect, it } from "vitest";
import {
  NOT_RATED,
  matrixCellLabel,
  ratedByText,
  ratingCellLabel,
  ratingSummaryShort,
  ratingSummaryText,
  ratingSummaryTitle,
} from "./competencyDisplay";
import { COMPETENCY_RATING_COLORS, competencyRatingColors, masteryLevelTint } from "@/components/practice/masteryLevelColor";
import { COMPETENCY_RATINGS } from "@/shared/competencyFrameworks";

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("competencyRatingColors", () => {
  it("covers every rating, each step distinct", () => {
    expect(Object.keys(COMPETENCY_RATING_COLORS).sort()).toEqual(COMPETENCY_RATINGS.map((r) => r.value).sort());
    const washes = COMPETENCY_RATINGS.map((r) => competencyRatingColors(r.value).bg);
    expect(new Set(washes).size).toBe(3);
  });

  it("text clears WCAG AA on its own wash", () => {
    for (const { value } of COMPETENCY_RATINGS) {
      const { bg, fg } = competencyRatingColors(value);
      expect(contrast(fg, bg), value).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("proficient is the on-pace green; developing is not the behind-grade slate", () => {
    expect(competencyRatingColors("proficient").bg).toBe(masteryLevelTint(4, 4, "gradeRelative"));
    expect(competencyRatingColors("developing").bg).not.toBe(masteryLevelTint(2, 4, "gradeRelative"));
  });
});

describe("rating summary wording", () => {
  const none = { rated: 0, proficient: 0, total: 4 };
  const some = { rated: 3, proficient: 2, total: 4 };

  it("profile: '2 of 4 proficient', or Not rated", () => {
    expect(ratingSummaryText(some)).toBe("2 of 4 proficient");
    expect(ratingSummaryText(none)).toBe(NOT_RATED);
    expect(ratingSummaryText(null)).toBe("Not rated");
  });

  it("matrix: '2/4', or nothing", () => {
    expect(ratingSummaryShort(some)).toBe("2/4");
    expect(ratingSummaryShort(none)).toBeNull();
    expect(ratingSummaryTitle(some)).toBe("3 of 4 rated, 2 proficient");
  });

  it("says who rated it and when", () => {
    const at = new Date(2026, 10, 24).getTime();
    expect(ratedByText({ byName: "Avery Stone", at })).toBe("Rated by Avery Stone on Nov 24");
    expect(ratedByText({ byName: null, at })).toBe("Rated on Nov 24");
  });
});

describe("ratingCellLabel", () => {
  it("names the rating, or not rated, never 'no data'", () => {
    expect(ratingCellLabel({ scholarName: "Kai Kahale", competencyLabel: "Accuracy", rating: "proficient" })).toBe(
      "Kai Kahale, Accuracy: proficient. Show details.",
    );
    expect(ratingCellLabel({ scholarName: "Kai Kahale", competencyLabel: "Rate", rating: "in_progress" })).toBe(
      "Kai Kahale, Rate: in progress. Show details.",
    );
    expect(ratingCellLabel({ scholarName: "Kai Kahale", competencyLabel: "Prosody", rating: null })).toBe(
      "Kai Kahale, Prosody: not rated. Show details.",
    );
    expect(matrixCellLabel({ scholarName: "Kai Kahale", competencyLabel: "Voice", level: null, gradeEquivalent: 3 })).toContain(
      "no data",
    );
  });

  it("labels the parent by its summary", () => {
    expect(
      ratingCellLabel({
        scholarName: "Kai Kahale",
        competencyLabel: "Reading fluency",
        rating: null,
        summary: { rated: 3, proficient: 2, total: 4 },
      }),
    ).toBe("Kai Kahale, Reading fluency: 2 of 4 proficient. Show details.");
    expect(
      ratingCellLabel({
        scholarName: "Kai Kahale",
        competencyLabel: "Reading fluency",
        rating: null,
        summary: { rated: 0, proficient: 0, total: 4 },
      }),
    ).toBe("Kai Kahale, Reading fluency: not rated. Show details.");
  });
});
