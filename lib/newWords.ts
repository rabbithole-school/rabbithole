/**
 * The one rule for a scholar's "new word": an uncommon real word they used in
 * their own messages. Pure, so the ingest (convex/scholarNewWords.ts), the
 * parent "Reading & writing" tab and the teacher profile all apply the same
 * test.
 *
 * "Real word, not a typo, not common" is answered by the SCOWL frequency tiers
 * in convex/lib/englishWordTiers.generated.ts: a word must sit in the UNCOMMON
 * or RARE tier, and must not just be a plain inflection of a COMMON word
 * ("clicked" is "click" with an ending, not new vocabulary).
 */
import {
  COMMON_WORDS_TEXT,
  RARE_WORDS_TEXT,
  UNCOMMON_WORDS_TEXT,
} from "../convex/lib/englishWordTiers.generated";
import { BLOCKED_NEW_WORDS, BLOCKED_STEM_EXCEPTIONS } from "./newWordsBlocklist";

export type NewWordTier = "uncommon" | "rare";

export interface QualifyingWord {
  word: string;
  tier: NewWordTier;
  sentence: string;
}

export const MIN_NEW_WORD_LENGTH = 5;
export const MAX_SENTENCE_CHARS = 160;

const TOKEN_RE = /[A-Za-z]+(?:[’'][a-z]+)?/g;
const SENTENCE_SPLIT_RE = /(?<=[.!?])\s+/;

interface Tiers {
  common: Set<string>;
  uncommon: Set<string>;
  rare: Set<string>;
}

// The three lists hold ~90k words; split them once per isolate, on first use,
// so modules that import this file but never test a word pay nothing.
let tiers: Tiers | null = null;
function getTiers(): Tiers {
  if (!tiers) {
    tiers = {
      common: new Set(COMMON_WORDS_TEXT.split(" ")),
      uncommon: new Set(UNCOMMON_WORDS_TEXT.split(" ")),
      rare: new Set(RARE_WORDS_TEXT.split(" ")),
    };
  }
  return tiers;
}

const SUFFIXES: Array<[suffix: string, replacement: string]> = [
  ["ies", "y"],
  ["ied", "y"],
  ["ing", ""],
  ["est", ""],
  ["es", ""],
  ["ed", ""],
  ["er", ""],
  ["ly", ""],
  ["s", ""],
  ["d", ""],
];

const VOWELS = new Set(["a", "e", "i", "o", "u"]);

/** Stems a plain inflection could have come from: one ending off, then the
 *  spelling repairs English makes when adding it (clapped → clap, baking → bake). */
export function inflectionStems(word: string): string[] {
  const stems = new Set<string>();
  for (const [suffix, replacement] of SUFFIXES) {
    if (!word.endsWith(suffix) || word.length - suffix.length < 2) continue;
    const stem = word.slice(0, -suffix.length) + replacement;
    stems.add(stem);
    if (replacement) continue;
    const last = stem[stem.length - 1];
    if (stem.length >= 3 && last === stem[stem.length - 2] && !VOWELS.has(last)) {
      stems.add(stem.slice(0, -1));
    }
    stems.add(`${stem}e`);
  }
  stems.delete(word);
  return [...stems];
}

/** The word's tier when it counts as a new word, else null. Expects lowercase. */
export function newWordTier(word: string): NewWordTier | null {
  if (word.length < MIN_NEW_WORD_LENGTH) return null;
  const { common, uncommon, rare } = getTiers();
  const tier: NewWordTier | null = uncommon.has(word)
    ? "uncommon"
    : rare.has(word)
      ? "rare"
      : null;
  if (!tier) return null;
  for (const stem of inflectionStems(word)) {
    if (common.has(stem)) return null;
  }
  return tier;
}

/** The sentence holding the word, whitespace-collapsed and capped, otherwise
 *  exactly as the child wrote it. */
export function sentenceContaining(text: string, word: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  const sentences = collapsed.split(SENTENCE_SPLIT_RE);
  const wordRe = new RegExp(`(^|[^A-Za-z])${word}([^A-Za-z]|$)`, "i");
  const sentence = sentences.find((s) => wordRe.test(s)) ?? collapsed;
  return capSentence(sentence, word);
}

function capSentence(sentence: string, word: string): string {
  if (sentence.length <= MAX_SENTENCE_CHARS) return sentence;
  // Keep the word visible: start the window a little before it when it sits
  // past the cut.
  const at = sentence.search(new RegExp(`(?<![A-Za-z])${word}(?![A-Za-z])`, "i"));
  const budget = MAX_SENTENCE_CHARS - 1;
  if (at < 0 || at + word.length <= budget) {
    return `${sentence.slice(0, budget).trimEnd()}…`;
  }
  const start = Math.max(0, at - 40);
  const body = sentence.slice(start, start + budget - 1).trim();
  const tail = start + budget - 1 < sentence.length ? "…" : "";
  return `…${body}${tail}`;
}

// Dictionary words that are not vocabulary: calendar names, and casual
// spellings a speech-to-text engine or a fast typist produces.
const NOT_VOCABULARY = new Set([
  "january", "february", "march", "april", "june", "july", "august",
  "september", "october", "november", "december",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "gonna", "kinda", "wanna", "gotta", "sorta", "dunno", "lemme", "gimme",
  "yeah", "okay", "nope", "hmmm", "haha",
  // Family and baby-talk words: real dictionary entries, but not the words a
  // parent hopes to see listed as growth.
  "mommy", "daddy", "mama", "mamma", "papa", "grandma", "grandpa", "granny",
  "grammy", "nana", "auntie", "kiddo", "kiddie", "yummy", "yucky", "stinky",
  "poopy", "tummy", "doggy", "doggie", "kitty", "bunny", "piggy", "teddy",
  "boogers", "booger", "potty", "binky", "blankie", "horsey", "birdie",
  "sissy", "bubba", "beddy", "nighty", "jammies", "tushy", "owie",
]);

/** The word, or the plain stem of it ("kitties" → "kitty", "mondays"), is on
 *  the not-vocabulary list. */
function isNotVocabulary(word: string): boolean {
  return NOT_VOCABULARY.has(word) || inflectionStems(word).some((stem) => NOT_VOCABULARY.has(stem));
}

/** True for a word that must never be recorded or shown (lib/newWordsBlocklist.ts):
 *  the word itself, or any stem a plural or verb ending could have come from
 *  ("rapists" → "rapist"). Expects lowercase. */
export function isBlockedNewWord(word: string): boolean {
  if (BLOCKED_NEW_WORDS.has(word)) return true;
  if (BLOCKED_STEM_EXCEPTIONS.has(word)) return false;
  return inflectionStems(word).some((stem) => BLOCKED_NEW_WORDS.has(stem));
}

// A line-start list bullet: "- ", "• ", "* " or "1. " at the start of a line.
const LIST_BULLET_BEFORE_RE = /(^|\n)[ \t]*(?:[-•*]|\d+[.)])$/;

/** True when the token is capitalized somewhere other than the start of a
 *  sentence: a name or a title ("the Protectorate", "Ms. Rivera"), which is a
 *  label the child is repeating, not a word they reached for. */
function isMidSentenceCapital(text: string, token: string, index: number): boolean {
  const first = token[0];
  if (first === first.toLowerCase()) return false;
  // ALL CAPS is shouting, not a name.
  if (token.length > 1 && token === token.toUpperCase()) return false;
  const before = text.slice(0, index).trimEnd();
  if (before === "") return false;
  // The first word of a list item is sentence-initial, not a name.
  if (LIST_BULLET_BEFORE_RE.test(before)) return false;
  return !/[.!?:\n"“(]$/.test(before);
}

/** For each character, whether it sits inside a quotation: between a pair of
 *  double quotes, straight ("…") or curly (“…”). An unclosed opening quote
 *  covers the rest of the text. Apostrophes and single quotes never open one,
 *  so contractions are safe. */
function quotedMask(text: string): boolean[] {
  const mask = new Array<boolean>(text.length).fill(false);
  let inside = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inside = !inside;
    } else if (ch === "“") {
      inside = true;
    } else if (ch === "”") {
      inside = false;
    } else {
      mask[i] = inside;
    }
  }
  return mask;
}

/**
 * The distinct new words in one message, each with its sentence and tier.
 * `exclude` holds lowercase words that never count for this scholar (their
 * own name: "timothy" is also a grass, and a teacher typing in the scholar's
 * session writes the name in lowercase). A word inside a quotation is
 * someone else's (a passage the child pasted or copied out), so it never counts.
 */
export function qualifyingWords(text: string, exclude?: ReadonlySet<string>): QualifyingWord[] {
  const found = new Map<string, QualifyingWord>();
  const quoted = quotedMask(text);
  for (const match of text.matchAll(TOKEN_RE)) {
    if (quoted[match.index ?? 0]) continue;
    const word = match[0].toLowerCase();
    if (word.includes("'") || word.includes("’") || found.has(word)) continue;
    if (isNotVocabulary(word) || exclude?.has(word) || isBlockedNewWord(word)) continue;
    if (isMidSentenceCapital(text, match[0], match.index ?? 0)) continue;
    const tier = newWordTier(word);
    if (!tier) continue;
    found.set(word, { word, tier, sentence: sentenceContaining(text, word) });
  }
  return [...found.values()];
}

// ── Who wrote it ─────────────────────────────────────────────────────────

// "Jordan here." at the start: an adult announcing themselves.
const SPEAKER_OPENER_RE = /^\s*[A-Za-z]+\s+here\b[.,:!]?/i;
const SELF_INTRODUCTION_RE = /\b(my name|i am|i'm|im)\b/i;

/**
 * True when a message in the scholar's session reads as an adult typing
 * without the staff flag: it opens by announcing a speaker ("Jordan here."),
 * or it names the scholar by first name without the writer introducing
 * themselves (a child rarely writes their own name except as "my name is").
 * The ingest skips such a message whole.
 */
export function looksStaffTyped(text: string, scholarFirstName: string | undefined): boolean {
  if (SPEAKER_OPENER_RE.test(text)) return true;
  const name = (scholarFirstName ?? "").replace(/[^A-Za-z]/g, "");
  if (!name) return false;
  const nameRe = new RegExp(`(?<![A-Za-z])${name}(?![A-Za-z])`, "i");
  return nameRe.test(text) && !SELF_INTRODUCTION_RE.test(text);
}

/**
 * True when a turn recorded as typed was most likely dictated through the
 * iPad keyboard's own microphone, which leaves doubled spaces between words
 * ("a widget  maker  for  the page"). Two such gaps are needed; one is a slip
 * of the thumb. Line breaks and indentation do not count.
 */
export function looksKeyboardDictated(text: string): boolean {
  return (text.match(/\w {2,}(?=\w)/g)?.length ?? 0) >= 2;
}

// ── Choosing what to show ────────────────────────────────────────────────

export interface NewWordRow {
  word: string;
  tier: NewWordTier;
  firstUsedAt: number;
  sentence: string;
  /** The first use was dictated, so speech-to-text may have misheard it. */
  spoken?: boolean;
}

export interface NewWordHighlights {
  featured: { word: string; firstUsedAt: number; sentence: string; spoken: boolean }[];
  more: string[];
}

export const FEATURED_NEW_WORDS = 3;
export const MORE_NEW_WORDS = 6;
const MIN_FEATURED_SENTENCE_WORDS = 4;

function sentenceWordCount(sentence: string): number {
  return sentence.split(/\s+/).filter((part) => /[A-Za-z]/.test(part)).length;
}

/** How impressive a word looks to a parent: its length, plus two for a rare one. */
function featuredScore(row: NewWordRow): number {
  return row.word.length + (row.tier === "rare" ? 2 : 0);
}

/**
 * Three featured words (highest score first: length, plus two for a rare
 * word; ties go to a typed word over a spoken one, then the more recent; each
 * with a sentence long enough to read as context; at most one per day so they
 * span the term) and up to six more, most recent first. Never the full list:
 * the tab shows a sample of growth, not an inventory.
 */
export function selectNewWordHighlights(
  rows: NewWordRow[],
  dayKeyOf: (ms: number) => string,
): NewWordHighlights {
  const ranked = [...rows].sort((a, b) => {
    const score = featuredScore(b) - featuredScore(a);
    if (score !== 0) return score;
    if (Boolean(a.spoken) !== Boolean(b.spoken)) return a.spoken ? 1 : -1;
    if (a.firstUsedAt !== b.firstUsedAt) return b.firstUsedAt - a.firstUsedAt;
    return a.word.localeCompare(b.word);
  });

  const featured: NewWordRow[] = [];
  const featuredDays = new Set<string>();
  for (const row of ranked) {
    if (featured.length >= FEATURED_NEW_WORDS) break;
    if (sentenceWordCount(row.sentence) < MIN_FEATURED_SENTENCE_WORDS) continue;
    const day = dayKeyOf(row.firstUsedAt);
    if (featuredDays.has(day)) continue;
    featuredDays.add(day);
    featured.push(row);
  }

  const featuredWords = new Set(featured.map((row) => row.word));
  const more = [...rows]
    .filter((row) => !featuredWords.has(row.word))
    .sort((a, b) => b.firstUsedAt - a.firstUsedAt || a.word.localeCompare(b.word))
    .slice(0, MORE_NEW_WORDS)
    .map((row) => row.word);

  return {
    featured: featured.map(({ word, firstUsedAt, sentence, spoken }) => ({
      word,
      firstUsedAt,
      sentence,
      spoken: spoken === true,
    })),
    more,
  };
}
