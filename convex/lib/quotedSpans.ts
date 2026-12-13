/**
 * Strip quoted sentences from a scorer's point before a family sees it. A
 * stored strength or weakness keeps the child's own words in a separate
 * `quote` field, but the `point` sometimes quotes text too ("Strong verbs
 * like “dashed”"). The family read never carries the child's sentences.
 *
 * A quoted span of one or two words (at most 20 characters once trimmed) is a
 * word-level example ("Mixes up “to” and “too”"), not a sentence, so it is
 * kept and always written in plain curly double quotes, whatever mark it
 * arrived in. A longer span becomes "…".
 *
 * Quotation marks recognised: straight double ("…"), curly double (“…”),
 * curly single (‘…’) and straight single ('…'). A curly single quote closes
 * only where no letter follows it, so the apostrophe in ‘don’t stop’ stays
 * inside the span and an apostrophe in a word outside any span ("the child’s")
 * is left alone. A straight single quote opens only after a non-letter and
 * closes only before a non-letter, so "Doesn't" and "students' work" are left
 * alone.
 *
 * A double or curly quotation mark with no partner left after pairing ends the
 * point there: what follows it may be the child's words.
 *
 * Returns null when nothing but "…" and punctuation would be left.
 */

const ELLIPSIS = "…";
const MAX_EXAMPLE_CHARS = 20;
const MAX_EXAMPLE_WORDS = 2;

const PAIRED = [
  /“[^“”]*”/g, // curly double
  /"[^"]*"/g, // straight double
  /‘(.*?)’(?!\p{L})/gu, // curly single, closing where no letter follows
  /(?<![\p{L}\p{N}])'(.+?)'(?![\p{L}\p{N}])/gu, // straight single, not an apostrophe
];

/** A quotation mark still present once pairs are gone. A ’ followed by a letter is an apostrophe. */
const STRAY = /["“”‘]|’(?!\p{L})/u;

function isWordExample(inner: string): boolean {
  const trimmed = inner.trim();
  if (trimmed === "" || trimmed.length > MAX_EXAMPLE_CHARS) return false;
  return trimmed.split(/\s+/).length <= MAX_EXAMPLE_WORDS;
}

export function stripQuotedSpans(point: string): string | null {
  // Kept examples wait behind placeholders so later passes do not re-read their marks.
  const kept: string[] = [];
  const replaceSpan = (span: string): string => {
    const inner = span.slice(1, -1);
    if (!isWordExample(inner)) return ELLIPSIS;
    kept.push(`“${inner.trim()}”`);
    return `\uE000${kept.length - 1}\uE001`;
  };
  let text = point;
  for (const pattern of PAIRED) text = text.replace(pattern, replaceSpan);
  const stray = text.search(STRAY);
  if (stray >= 0) text = `${text.slice(0, stray)}${ELLIPSIS}`;
  text = text
    .replace(/\s+/g, " ")
    // "… …", "……" → "…"
    .replace(/…(?:\s*…)+/g, ELLIPSIS)
    // No space before punctuation.
    .replace(/\s+([,.;:!?)\]])/g, "$1")
    // "…." at the very end reads as a stutter.
    .replace(/…[.,;:]+$/, ELLIPSIS)
    // Doubled punctuation left where a span sat between two marks.
    .replace(/([,;:])\s*[,;:]+/g, "$1")
    .trim();
  if (text.replace(/[…\s\p{P}]/gu, "") === "") return null;
  return text.replace(/\uE000(\d+)\uE001/g, (_, i: string) => kept[Number(i)] ?? "");
}

/** Each point stripped, with points left empty dropped. */
export function familyPoints(points: readonly { point: string }[]): string[] {
  return points.map((p) => stripQuotedSpans(p.point)).filter((p): p is string => p !== null);
}
