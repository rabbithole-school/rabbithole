/**
 * Single entry point for OpenAI's image models. `openaiGenerateImage` is the
 * charm layer's sprite generator (manipulative theme icons, world species
 * sprites, earned flair, quest badges); `openaiPaintImage`, at the bottom, is
 * the art room's painter (cards and the booth's group portrait).
 *
 * WHY this exists beside lib/gemini.ts: every one of those four pipelines needs
 * a TRANSPARENT sprite, and Gemini's image models cannot emit alpha. So they all
 * used to render the subject on a flat chroma screen and key it out afterwards
 * (the now-deleted lib/chromaImage.ts) — a second lossy step that fringed soft
 * edges, forced a dozen words of "perfectly flat uniform green, no shadow" into
 * every prompt, and still failed on the exact art that needs alpha most (an
 * embroidered patch's merrowed border, a medallion's specular falloff).
 * `background: "transparent"` removes the whole apparatus: the model returns
 * real alpha, antialiased, with no key to tune.
 *
 * Runtime-agnostic (fetch + base64 only), same return shape as
 * `geminiGenerateImage` so call sites differ by one line.
 *
 * Measured against this org 2026-09-15 (1024x1024, background transparent):
 * background pixels come back at alpha 0 with clean corners, subject pixels at
 * alpha 251-254 (visually opaque), and ~1% of pixels carry a genuine
 * antialiased edge ramp. Latency 9-19s; quality "low" = 196 output image
 * tokens, "medium" = 439.
 */

import { OPENAI_ART_IMAGE_MODEL, OPENAI_IMAGE_MODEL, type OpenAIImageModel } from "./models";
import { base64ToBytes } from "./imageBytes";
import { postOpenAIWithRetry } from "./openaiRetry";
import type { UsageBreakdown } from "./usage";

export type OpenAIImageQuality = "low" | "medium" | "high";

/**
 * Generate one image and return its bytes, or null on any failure (no key,
 * HTTP error, exhausted retries, no image in the response). Callers decide how
 * to surface null — every charm pipeline marks its row failed and leaves the
 * previous art live.
 *
 * `quality` is the cost/fidelity dial and should match the DISPLAY size:
 * "low" for art that tiles at 32-64px, "medium" for art shown large.
 */
export async function openaiGenerateImage(
  prompt: string,
  opts?: {
    quality?: OpenAIImageQuality;
    size?: string;
    model?: OpenAIImageModel;
  },
): Promise<{
  bytes: Uint8Array;
  mimeType: string;
  model: OpenAIImageModel;
  quality: OpenAIImageQuality;
} | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.error("[openaiImage] OPENAI_API_KEY is not set");
    return null;
  }

  const model = opts?.model ?? OPENAI_IMAGE_MODEL;
  const quality = opts?.quality ?? "medium";
  const body = JSON.stringify({
    model,
    prompt,
    size: opts?.size ?? "1024x1024",
    quality,
    // The two that matter: real alpha, in a format that can carry it.
    background: "transparent",
    output_format: "png",
    n: 1,
  });

  // 429/5xx/transport failures retry inside postOpenAIWithRetry (see there).
  const data = (await postOpenAIWithRetry(
    "https://api.openai.com/v1/images/generations",
    apiKey,
    body,
    "openaiImage",
  )) as { data?: Array<{ b64_json?: unknown }> } | null;
  if (!data) return null;
  const b64 = data?.data?.[0]?.b64_json;
  if (typeof b64 !== "string" || !b64) {
    console.error("[openaiImage] response carried no image");
    return null;
  }
  return { bytes: base64ToBytes(b64), mimeType: "image/png", model, quality };
}

/**
 * The art room's two frame shapes, in exact pixels. The model accepts any
 * multiple of 16, so the wall gets true 9:16 and 16:9 with nothing to crop
 * (checked 2026-11-23).
 */
export type OpenAIPaintSize = "864x1536" | "1536x864";

/** A reference image: base64 bytes plus their MIME type. */
export type OpenAIPaintReference = { base64: string; mimeType: string };

/**
 * Paint one opaque artwork for the art room: a card, the booth's day-zero
 * frame, or the booth's group portrait. With `references`, the images go to
 * /v1/images/edits in order (image 1 first), which is how the booth hands over
 * the albatross anchor and each arrival's photo. Without them it is a plain
 * generation.
 *
 * Returns JPEG bytes plus the call's token usage, or null on any failure (no
 * key, HTTP error after retries, no image in the response). The caller decides
 * what a null means for its surface.
 *
 * "medium" quality is what the November 2026 bake-off judged. Measured that
 * day: about 18 s for one 864x1536 painting and about 25 s for a booth
 * recompose with nine references. Calls slow down (up to ~45 s) when ten run
 * at once, but the booth paints one at a time, so that does not arise there.
 */
export async function openaiPaintImage(
  prompt: string,
  opts: {
    size: OpenAIPaintSize;
    references?: OpenAIPaintReference[];
    quality?: OpenAIImageQuality;
    /** Why a null came back, for callers that keep it beside a failed row. */
    onFailure?: (reason: string) => void;
    /** Cap on the whole call, retries included (see postOpenAIWithRetry). */
    budgetMs?: number;
  },
): Promise<{
  bytes: Uint8Array;
  mimeType: "image/jpeg";
  model: typeof OPENAI_ART_IMAGE_MODEL;
  usage: UsageBreakdown;
} | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.error("[openaiPaint] OPENAI_API_KEY is not set");
    opts.onFailure?.("no OPENAI_API_KEY");
    return null;
  }

  const model = OPENAI_ART_IMAGE_MODEL;
  const references = opts.references ?? [];
  const body = JSON.stringify({
    model,
    prompt,
    size: opts.size,
    quality: opts.quality ?? "medium",
    output_format: "jpeg",
    n: 1,
    ...(references.length
      ? {
          images: references.map((r) => ({
            image_url: `data:${r.mimeType};base64,${r.base64}`,
          })),
        }
      : {}),
  });
  const url = references.length
    ? "https://api.openai.com/v1/images/edits"
    : "https://api.openai.com/v1/images/generations";

  const data = (await postOpenAIWithRetry(url, apiKey, body, "openaiPaint", {
    onFailure: opts.onFailure,
    budgetMs: opts.budgetMs,
  })) as {
    data?: Array<{ b64_json?: unknown }>;
    usage?: { input_tokens?: unknown; output_tokens?: unknown };
  } | null;
  if (!data) return null;
  const b64 = data.data?.[0]?.b64_json;
  if (typeof b64 !== "string" || !b64) {
    console.error("[openaiPaint] response carried no image");
    opts.onFailure?.("response carried no image");
    return null;
  }
  const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : 0);
  return {
    bytes: base64ToBytes(b64),
    mimeType: "image/jpeg",
    model,
    usage: {
      inputTokens: count(data.usage?.input_tokens),
      cacheWriteTokens: 0,
      cacheWrite1hTokens: 0,
      cacheReadTokens: 0,
      outputTokens: count(data.usage?.output_tokens),
    },
  };
}
