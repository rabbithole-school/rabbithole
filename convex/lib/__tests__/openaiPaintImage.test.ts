import { afterEach, describe, expect, it, vi } from "vitest";
import { openaiPaintImage } from "../openaiImage";
import { OPENAI_ART_IMAGE_MODEL } from "../models";

// One tiny JPEG-ish payload; the helper only base64-decodes it.
const IMAGE_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");

function okResponse() {
  return new Response(
    JSON.stringify({
      data: [{ b64_json: IMAGE_B64 }],
      usage: { input_tokens: 5000, output_tokens: 924 },
    }),
    { status: 200 },
  );
}

describe("openaiPaintImage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("paints from text alone through the generations endpoint", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    const result = await openaiPaintImage("Albert on a cliff", { size: "1536x864" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/images/generations");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      model: OPENAI_ART_IMAGE_MODEL,
      prompt: "Albert on a cliff",
      size: "1536x864",
      quality: "medium",
      output_format: "jpeg",
    });
    expect(body.images).toBeUndefined();
    expect(result?.mimeType).toBe("image/jpeg");
    expect(Array.from(result?.bytes ?? [])).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    expect(result?.usage).toMatchObject({ inputTokens: 5000, outputTokens: 924 });
  });

  it("sends references, in order, to the edits endpoint as data URLs", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    await openaiPaintImage("Paint the group", {
      size: "864x1536",
      references: [
        { base64: "QU5DSE9S", mimeType: "image/png" },
        { base64: "UEhPVE8=", mimeType: "image/jpeg" },
      ],
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/images/edits");
    expect(JSON.parse(init.body as string).images).toEqual([
      { image_url: "data:image/png;base64,QU5DSE9S" },
      { image_url: "data:image/jpeg;base64,UEhPVE8=" },
    ]);
  });

  it("returns null when the response has no image", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })),
    );
    expect(await openaiPaintImage("x", { size: "864x1536" })).toBeNull();
  });

  it("reports a refused request through onFailure", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"error":{"message":"bad size"}}', { status: 400 })),
    );
    const reasons: string[] = [];
    const result = await openaiPaintImage("x", {
      size: "864x1536",
      onFailure: (r) => reasons.push(r),
    });
    expect(result).toBeNull();
    expect(reasons).toEqual(['HTTP 400: {"error":{"message":"bad size"}}']);
  });

  it("gives up on a stalled request when the budget runs out", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    // Never answers; only the abort signal ends it.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ),
    );
    const reasons: string[] = [];
    const started = Date.now();
    const result = await openaiPaintImage("x", {
      size: "864x1536",
      budgetMs: 50,
      onFailure: (r) => reasons.push(r),
    });
    expect(result).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(reasons).toEqual(["no reply within 0 s"]);
  });

  it("does not wait out a rate limit longer than the budget", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    const fetchMock = vi.fn(
      async () =>
        new Response('{"error":{"message":"Please try again in 30s."}}', { status: 429 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const reasons: string[] = [];
    const started = Date.now();
    const result = await openaiPaintImage("x", {
      size: "864x1536",
      budgetMs: 5_000,
      onFailure: (r) => reasons.push(r),
    });
    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(reasons[0]).toMatch(/^rate limited, no time left to retry/);
  });

  it("returns null without calling out when the key is missing", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await openaiPaintImage("x", { size: "864x1536" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
