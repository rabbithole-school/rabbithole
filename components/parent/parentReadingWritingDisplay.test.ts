import { describe, expect, test } from "vitest";
import {
  competencyRowOpens,
  hasSpokenFeatured,
  piecesOfWorkLine,
  phonicsDaysLine,
  phonicsLevelsLine,
  readingContextLine,
  dictationLine,
  readingNoteBody,
  readingNoteBodyFor,
  readingNoteBodyWithLevels,
  remainingWordCount,
  sinceDayText,
} from "./parentReadingWritingDisplay";

describe("parent reading & writing display", () => {
  test("context line names the term start, or stops at the name with no term", () => {
    expect(readingContextLine("Hoku", "2026-08-11")).toBe("Hoku's reading & writing · this term, since Aug 11");
    expect(readingContextLine("Hoku", null)).toBe("Hoku's reading & writing");
  });

  test("since text formats the school day without shifting it", () => {
    expect(sinceDayText("2026-10-13")).toBe("since Oct 13");
  });

  test("and-N-more counts what is not on screen, never negative", () => {
    expect(remainingWordCount(14, 3, 6)).toBe(5);
    expect(remainingWordCount(9, 3, 6)).toBe(0);
    expect(remainingWordCount(4, 3, 6)).toBe(0);
  });

  test("the dictation note shows only when a featured word was spoken", () => {
    expect(hasSpokenFeatured([{ spoken: false }, { spoken: true }])).toBe(true);
    expect(hasSpokenFeatured([{ spoken: false }])).toBe(false);
    expect(hasSpokenFeatured([])).toBe(false);
  });

  test("note body uses the first name and no pronouns", () => {
    const body = readingNoteBody("Hoku");
    expect(body).toContain("what Hoku writes");
    expect(body).not.toMatch(/\b(he|she|they|his|her|their)\b/i);
  });

  test("the note body says where the levels come from only when the table shows", () => {
    expect(readingNoteBodyFor("Hoku", false)).toBe(readingNoteBody("Hoku"));
    const body = readingNoteBodyFor("Hoku", true);
    expect(body).toBe(readingNoteBodyWithLevels("Hoku"));
    expect(body).toContain("longer writing in Rabbithole, paper work teachers have scanned in");
    expect(body).toContain("isn't scanned");
    expect(body).not.toContain("leaves out");
    expect(body.endsWith("For the whole picture, ")).toBe(true);
    expect(body).not.toMatch(/\b(he|she|they|his|her|their)\b/i);
  });

  test("the dictation line shows only for a child who dictates and has a writing level", () => {
    const withLevel = [{ key: "writing", status: "level", level: 4.5 }];
    expect(dictationLine("Hoku", true, withLevel)).toBe(
      "Hoku writes by voice, so the writing level reflects what Hoku says. Spelling and punctuation are judged only from handwriting.",
    );
    expect(dictationLine("Hoku", false, withLevel)).toBeNull();
    expect(dictationLine("Hoku", true, [{ key: "writing", status: "not_enough" }])).toBeNull();
    expect(dictationLine("Hoku", true, [{ key: "reading_comprehension", status: "level", level: 5 }])).toBeNull();
  });

  test("the phonics levels line says this term, or the last four months with no term, and pluralizes", () => {
    expect(phonicsLevelsLine(2, "2026-08-11")).toBe("2 levels finished this term");
    expect(phonicsLevelsLine(1, "2026-08-11")).toBe("1 level finished this term");
    expect(phonicsLevelsLine(0, "2026-08-11")).toBe("0 levels finished this term");
    expect(phonicsLevelsLine(3, null)).toBe("3 levels finished in the last four months");
    expect(phonicsLevelsLine(1, undefined)).toBe("1 level finished in the last four months");
  });

  test("the phonics days line pluralizes", () => {
    expect(phonicsDaysLine(9)).toBe("Practiced on 9 days in the last four weeks");
    expect(phonicsDaysLine(1)).toBe("Practiced on 1 day in the last four weeks");
  });
});

describe("parent reading & writing level detail", () => {
  const empty = { strengths: [], workingOn: [], pieces: [] };

  test("piecesOfWorkLine counts in words", () => {
    expect(piecesOfWorkLine(1)).toBe("Based on 1 piece of work");
    expect(piecesOfWorkLine(3)).toBe("Based on 3 pieces of work");
  });

  test("a row opens only with a level and something under it", () => {
    expect(competencyRowOpens({ ...empty, status: "not_enough" })).toBe(false);
    expect(competencyRowOpens({ ...empty, status: "level", level: 4 })).toBe(false);
    expect(competencyRowOpens({ ...empty, status: "level", level: 4, strengths: ["Vivid detail"] })).toBe(true);
    expect(competencyRowOpens({ ...empty, status: "level", level: 4, pieces: [{}] })).toBe(true);
    // Writing opens to its traits, and never without a level of its own.
    expect(competencyRowOpens({ ...empty, status: "level", level: 4.5, traits: [{}] })).toBe(true);
    expect(competencyRowOpens({ ...empty, status: "not_enough", traits: [{}] })).toBe(false);
  });
});
