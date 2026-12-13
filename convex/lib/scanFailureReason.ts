/**
 * One short, plain sentence for why a scan could not be read, shown in the
 * scanner inbox's "Couldn't read" section. The people who triage the inbox
 * are school staff, so the raw error (an API status, a stop reason, a parser
 * message) stays in the database for whoever debugs it and never reaches the
 * card.
 *
 * Inputs are `driveFileIngestions.failureReason` (folder sync) and
 * `portfolioItems.processingError` (upload, photo, Drive pick, the stale
 * sweep). Order matters: the first match wins.
 */
const RULES: Array<{ test: RegExp; reason: string }> = [
  // The 2026-11-23 failure: the reader spent its whole output budget.
  { test: /stop_reason: max_tokens/i, reason: "The scan was too long to read in one go." },
  { test: /timed out/i, reason: "Reading it took too long and stopped." },
  { test: /ANTHROPIC_API_KEY/, reason: "Scan reading isn’t switched on here." },
  { test: /scanner folder is not connected/i, reason: "The scanner folder isn’t connected." },
  {
    test: /Drive (download|metadata) failed \((403|404)\)/,
    reason: "The file isn’t in Google Drive anymore, or can’t be opened.",
  },
  { test: /Drive (download|metadata) failed/, reason: "Couldn’t download it from Google Drive." },
  { test: /Unsupported file type/i, reason: "This kind of file can’t be read. Use a PDF or a photo." },
  { test: /Storage blob missing/i, reason: "The uploaded file went missing." },
  {
    test: /(request_too_large|prompt is too long|too large|\b413\b)/i,
    reason: "The file is too big to read.",
  },
  { test: /(overloaded|rate.?limit|\b429\b|\b529\b)/i, reason: "The reader was busy. Trying again usually works." },
  { test: /(PDF|encrypted)/, reason: "The PDF couldn’t be opened." },
  {
    test: /(JSON|Unexpected token|Unexpected end|empty text)/i,
    reason: "The reader couldn’t make sense of the pages.",
  },
];

const FALLBACK = "Something went wrong while reading it.";

export function plainScanFailureReason(raw: string | undefined | null): string {
  if (!raw) return FALLBACK;
  for (const rule of RULES) {
    if (rule.test.test(raw)) return rule.reason;
  }
  return FALLBACK;
}
