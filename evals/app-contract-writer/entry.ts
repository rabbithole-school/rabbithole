// Bundle entry for the harness (run.mjs builds it with esbuild). Everything the
// harness drives is the SHIPPED code: the HTTP router (so it calls the real
// /aide-stream handler, which assembles the real system prompt and tools), the
// contract normalizer the create mutation applies, and the repo's own price
// table. Only the Convex ctx underneath is faked (see fakeCtx.mjs).
export { default as http } from "../../convex/http";
export { getFunctionName } from "convex/server";
export { buildContractPatch } from "../../convex/lib/buildContract";
export { DEFAULT_INSTITUTION_PROMPT_PROFILE } from "../../convex/lib/institutionPromptProfile";
export { costOf } from "../../convex/lib/usageReport";
export { MODELS } from "../../convex/lib/models";
export { resolveAideModel } from "../../convex/lib/aideModel";
