import { describe, expect, test } from "vitest";
import { familyPoints, stripQuotedSpans } from "../lib/quotedSpans";

describe("stripQuotedSpans", () => {
  test("one- and two-word spans are kept in curly double quotes, from every incoming style", () => {
    for (const q of [["'", "'"], ['"', '"'], ["‘", "’"], ["“", "”"]]) {
      expect(stripQuotedSpans(`Mixes up ${q[0]}to${q[1]}`)).toBe("Mixes up “to”");
      expect(stripQuotedSpans(`Spells ${q[0]}a lot${q[1]} as one word`)).toBe("Spells “a lot” as one word");
    }
  });

  test("a three-word span is stripped", () => {
    expect(stripQuotedSpans('Opens with "once upon a time" every story')).toBe("Opens with … every story");
    expect(stripQuotedSpans("Opens with a question: “Have you ever seen a manta ray?”.")).toBe(
      "Opens with a question: …",
    );
  });

  test("a two-word span over 20 characters is stripped", () => {
    expect(stripQuotedSpans('Writes "extraordinarily magnificent" a lot')).toBe("Writes … a lot");
  });

  test("a sentence and a word example in one point", () => {
    expect(stripQuotedSpans('Picks "dashed" and "crept" but writes "the lagoon shimmered in the sun"')).toBe(
      "Picks “dashed” and “crept” but writes …",
    );
  });

  test("curly single quotes keep an apostrophe inside the span", () => {
    expect(stripQuotedSpans("Repeats ‘don’t stop’ for effect")).toBe("Repeats “don’t stop” for effect");
    expect(stripQuotedSpans("Repeats ‘don’t stop at all’ for effect")).toBe("Repeats … for effect");
  });

  test("apostrophes only: unchanged", () => {
    expect(stripQuotedSpans("Keeps the reader’s attention; the story’s ending lands")).toBe(
      "Keeps the reader’s attention; the story’s ending lands",
    );
    expect(stripQuotedSpans("Doesn't yet vary sentence openings")).toBe("Doesn't yet vary sentence openings");
    expect(stripQuotedSpans("Checks the students' work and doesn't rush")).toBe(
      "Checks the students' work and doesn't rush",
    );
  });

  test("real outputs", () => {
    expect(stripQuotedSpans('Doesn\'t capitalize the days of the week, and once writes a lowercase "i"')).toBe(
      "Doesn't capitalize the days of the week, and once writes a lowercase “i”",
    );
    expect(stripQuotedSpans('Mixes up "to" and "too"')).toBe("Mixes up “to” and “too”");
  });

  test("an unpaired mark ends the point", () => {
    expect(stripQuotedSpans("Describes the tide as “a slow green")).toBe("Describes the tide as …");
    expect(stripQuotedSpans("Mixes up “to” and “too then more")).toBe("Mixes up “to” and …");
  });

  test("a point that is only a long quote is dropped", () => {
    expect(stripQuotedSpans("“The lagoon shimmered.”")).toBeNull();
    expect(stripQuotedSpans(' "one two three" , "four five six" ')).toBeNull();
  });

  test("collapses doubled spaces and adjacent spans", () => {
    expect(stripQuotedSpans('Lists  "red blue green"  "the sea sky" colours')).toBe("Lists … colours");
  });
});

describe("familyPoints", () => {
  test("drops points left empty, never reads the quote field", () => {
    expect(
      familyPoints([
        { point: "Vivid detail", quote: "The lagoon shimmered like glass." },
        { point: "“and then and then”", quote: "and then and then" },
      ] as { point: string; quote: string }[]),
    ).toEqual(["Vivid detail"]);
  });
});
