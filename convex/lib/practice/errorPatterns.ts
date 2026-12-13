// The six documented buggy-arithmetic patterns (Ashlock error-pattern
// taxonomy). Only the synthetic-scholar sim cast uses it now: a scripted
// misconception names one of these (curriculumSimShared.ts), and
// `errorPatternValidator` in schema.ts (on `syntheticScholarProfiles`) is kept
// in exact sync with this list. No grader classifies real answers against it
// any more; the legacy `practiceErrorEvents` rows carry these names too.
export const ERROR_PATTERNS = [
  "SMALLER_FROM_LARGER",
  "DROPPED_CARRY",
  "PLACE_MISALIGNMENT",
  "OFF_BY_ONE_SKIP",
  "REMAINDER_IGNORED",
  "REVERSED_OPERANDS",
] as const;

export type ErrorPattern = (typeof ERROR_PATTERNS)[number];
