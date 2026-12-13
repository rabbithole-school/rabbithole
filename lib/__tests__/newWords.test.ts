import { describe, expect, test } from "vitest";
import {
  inflectionStems,
  isBlockedNewWord,
  looksKeyboardDictated,
  looksStaffTyped,
  newWordTier,
  qualifyingWords,
  selectNewWordHighlights,
  sentenceContaining,
  type NewWordRow,
} from "../newWords";

const DAY_MS = 24 * 60 * 60 * 1000;
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe("newWordTier", () => {
  test.each([
    "foreshadow",
    "herbivore",
    "voyagers",
    "vertebrate",
    "pollinate",
    "aeration",
    "nitrates",
    "scurry",
    "lingered",
  ])("%s qualifies", (word) => {
    expect(newWordTier(word)).not.toBeNull();
  });

  test.each(["clicked", "cheering", "bottoms", "greens", "taller", "house", "because"])(
    "%s does not qualify",
    (word) => {
      expect(newWordTier(word)).toBeNull();
    },
  );

  test("short words and typos never qualify", () => {
    expect(newWordTier("scurr")).toBeNull();
    expect(newWordTier("helicoptur")).toBeNull();
  });
});

describe("inflectionStems", () => {
  test("undoubles a final consonant and restores a dropped e", () => {
    expect(inflectionStems("clapped")).toContain("clap");
    expect(inflectionStems("baking")).toContain("bake");
    expect(inflectionStems("berries")).toContain("berry");
    expect(inflectionStems("hurried")).toContain("hurry");
  });
});

describe("qualifyingWords", () => {
  test("returns distinct words with their own sentence, skipping contractions", () => {
    const words = qualifyingWords(
      "I clicked the button. The herbivore   ate leaves! Herbivore again? Didn't scurry'd",
    );
    expect(words.map((w) => w.word)).toEqual(["herbivore"]);
    expect(words[0].sentence).toBe("The herbivore ate leaves!");
  });

  test("caps a long sentence with an ellipsis and keeps the word in view", () => {
    const long = `${"word ".repeat(60)}then a vertebrate appeared ${"more ".repeat(20)}`;
    const sentence = sentenceContaining(long, "vertebrate");
    expect(sentence.length).toBeLessThanOrEqual(160);
    expect(sentence).toContain("vertebrate");
    expect(sentence.startsWith("…")).toBe(true);
    expect(sentence.endsWith("…")).toBe(true);
  });

  test("finds the word itself, not a longer word that starts with it", () => {
    const long = `The aquariums were full. ${"word ".repeat(40)}then the aquarium leaked ${"more ".repeat(10)}`;
    const sentence = sentenceContaining(long.replace(/\. /, ", "), "aquarium");
    expect(sentence).toContain("aquarium leaked");
  });
});

describe("blocked words", () => {
  test.each(["bitches", "bitching", "rapists", "fucking", "sodomized", "niggers", "suicidal", "heroin"])(
    "%s never counts",
    (word) => {
      expect(isBlockedNewWord(word)).toBe(true);
      expect(qualifyingWords(`The ${word} was there.`)).toEqual([]);
    },
  );

  test.each(["classroom", "cockpit", "shuttlecock", "assassin", "therapist", "grapes", "spices", "heroines", "scunthorpe"])(
    "%s is innocent",
    (word) => {
      expect(isBlockedNewWord(word)).toBe(false);
    },
  );

  test("innocent words that merely contain a blocked root still qualify", () => {
    expect(qualifyingWords("The pilot sat in the cockpit and the classroom cheered for the therapist.").map((w) => w.word))
      .toEqual(expect.arrayContaining(["cockpit", "classroom", "therapist"]));
  });
});

describe("selectNewWordHighlights", () => {
  const base = Date.UTC(2026, 9, 1, 12);
  const row = (word: string, day: number, over: Partial<NewWordRow> = {}): NewWordRow => ({
    word,
    tier: "uncommon",
    firstUsedAt: base + day * DAY_MS,
    sentence: `I think the ${word} is cool.`,
    ...over,
  });

  test("ranks by length plus two for rare, one per day, with a real sentence", () => {
    const rows = [
      row("scurry", 1),
      row("pollinate", 2),
      row("aeration", 3, { tier: "rare" }),
      row("vertebrate", 3, { tier: "rare", firstUsedAt: base + 3 * DAY_MS + 1000 }),
      row("foreshadow", 4, { sentence: "foreshadow" }),
      row("herbivore", 5),
      row("nitrates", 6),
    ];
    const { featured, more } = selectNewWordHighlights(rows, utcDay);
    expect(featured.map((f) => f.word)).toEqual(["vertebrate", "herbivore", "pollinate"]);
    expect(more).toEqual(["nitrates", "foreshadow", "aeration", "scurry"]);
  });

  test("a long uncommon word outranks a short rare one; a typed word wins a tie with a spoken one", () => {
    const rows = [
      row("nitrates", 1, { tier: "rare" }), // 8 + 2 = 10
      row("photosynthesis", 2), // 14
      row("pollinate", 3), // 9, typed
      row("herbivore", 4, { spoken: true }), // 9, spoken, more recent
    ];
    const { featured } = selectNewWordHighlights(rows, utcDay);
    expect(featured.map((f) => f.word)).toEqual(["photosynthesis", "nitrates", "pollinate"]);
    expect(featured.map((f) => f.spoken)).toEqual([false, false, false]);

    const spokenOnly = selectNewWordHighlights([row("herbivore", 4, { spoken: true })], utcDay);
    expect(spokenOnly.featured[0].spoken).toBe(true);
  });

  test("never more than 3 featured and 6 more", () => {
    const rows = Array.from({ length: 30 }, (_, i) => row(`word${String.fromCharCode(97 + i)}`, i));
    const { featured, more } = selectNewWordHighlights(rows, utcDay);
    expect(featured).toHaveLength(3);
    expect(more).toHaveLength(6);
  });
});

describe("qualifyingWords — names, calendar words and casual spellings", () => {
  const words = (text: string, exclude?: Set<string>) =>
    qualifyingWords(text, exclude).map((found) => found.word);

  test("a capitalized word mid-sentence is a name, not vocabulary", () => {
    expect(words("We read about the Protectorate today.")).not.toContain("protectorate");
    expect(words("It was a protectorate of the empire.")).toContain("protectorate");
  });

  test("a capitalized word that starts a sentence still counts", () => {
    expect(words("Herbivores eat plants. Vertebrate animals have a spine.")).toEqual(
      expect.arrayContaining(["herbivores", "vertebrate"]),
    );
  });

  test("the first word of a list item is sentence-initial, not a name", () => {
    for (const bullet of ["- ", "• ", "* ", "1. "]) {
      expect(words(`My list:\n${bullet}Herbivores eat plants`)).toContain("herbivores");
    }
    expect(words("We met - Protectorate guards")).not.toContain("protectorate");
  });

  test("shouting in capitals is not treated as a name", () => {
    expect(words("i saw a HERBIVORE")).toContain("herbivore");
  });

  test("months, weekdays and casual spellings never count", () => {
    expect(words("in august i am gonna go, it is kinda far")).toEqual([]);
  });

  test("the scholar's own name is excluded even in lowercase", () => {
    expect(words("timothy said the rocket should reenter", new Set(["timothy"]))).toEqual(["reenter"]);
  });
});


describe("qualifyingWords — quotations are not the child's own words", () => {
  const words = (text: string) => qualifyingWords(text).map((found) => found.word);

  test("a word inside quotes is skipped; the same word outside quotes counts", () => {
    expect(words('The book said "the herbivore ate leaves" today.')).not.toContain("herbivore");
    expect(words("The book said “the herbivore ate leaves” today.")).not.toContain("herbivore");
    expect(words("I think the herbivore ate leaves today.")).toContain("herbivore");
  });

  test("words after the closing quote count again", () => {
    expect(words('He said "hello there" and the herbivore ran.')).toContain("herbivore");
  });

  test("one long quoted passage yields nothing, closed or not", () => {
    expect(words('"The herbivore and the vertebrate pollinate the meadow."')).toEqual([]);
    expect(words("“The herbivore and the vertebrate pollinate the meadow")).toEqual([]);
    expect(words('Copy this: "The herbivore and the vertebrate pollinate')).toEqual([]);
  });

  test("apostrophes and single quotes do not start a quotation", () => {
    expect(words("I don't know why the herbivore ran.")).toContain("herbivore");
    expect(words("It's the 'big' herbivore, isn't it?")).toContain("herbivore");
  });
});

describe("looksStaffTyped", () => {
  test("an opener announcing a speaker", () => {
    expect(looksStaffTyped("Jordan here. Can you show the frog diagram?", "Hoku")).toBe(true);
    expect(looksStaffTyped("  avery here: please explain biodiversity", "Hoku")).toBe(true);
    expect(looksStaffTyped("I am here to learn about frogs", "Hoku")).toBe(false);
  });

  test("the scholar's own first name without a self-introduction", () => {
    expect(looksStaffTyped("hoku needs a harder problem about herbivores", "Hoku")).toBe(true);
    expect(looksStaffTyped("Please help Hoku with fractions.", "Hoku")).toBe(true);
    expect(looksStaffTyped("My name is Hoku and I like herbivores", "Hoku")).toBe(false);
    expect(looksStaffTyped("Hi, I'm Hoku!", "Hoku")).toBe(false);
    expect(looksStaffTyped("im hoku", "Hoku")).toBe(false);
  });

  test("the name only as part of a longer word does not count", () => {
    expect(looksStaffTyped("The hokulani star is bright", "Hoku")).toBe(false);
  });

  test("talking about a group is the scholar's own instruction", () => {
    expect(
      looksStaffTyped("Tell the students more about the frog problem and its impacts on biodiversity.", "Hoku"),
    ).toBe(false);
  });

  test("no first name means only the opener rule applies", () => {
    expect(looksStaffTyped("Herbivores are cool", undefined)).toBe(false);
    expect(looksStaffTyped("Herbivores are cool", "")).toBe(false);
  });
});

describe("looksKeyboardDictated", () => {
  test("two or more doubled spaces between words", () => {
    expect(looksKeyboardDictated("And birds  and you can get a widget  maker  for  the pag")).toBe(true);
    expect(looksKeyboardDictated("a widget  maker  here")).toBe(true);
  });

  test("one doubled space is a slip, not dictation", () => {
    expect(looksKeyboardDictated("The herbivore  ate leaves.")).toBe(false);
    expect(looksKeyboardDictated("The herbivore ate leaves.")).toBe(false);
  });

  test("line breaks and indentation do not count", () => {
    expect(looksKeyboardDictated("My list:\n  - frogs\n  - toads\n    - newts")).toBe(false);
    expect(looksKeyboardDictated("one\n\ntwo\n\nthree")).toBe(false);
    expect(looksKeyboardDictated("End.  Next one.  Last")).toBe(false);
  });
});

describe("qualifyingWords — family and baby-talk words", () => {
  test("never count", () => {
    expect(
      qualifyingWords("My mommy and grandpa gave the doggy a yummy treat for its tummy. Kitties and teddies too.").map((w) => w.word),
    ).toEqual([]);
  });
});
