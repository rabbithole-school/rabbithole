import { describe, expect, it } from "vitest";

import { holdLastAnswer } from "@/hooks/useContainedQuery";

// The held-answer transitions behind useContainedQueryHoldingLast, which the
// root-mounted ExternalAppHost and CodeArtifactWebView read through.
describe("holdLastAnswer", () => {
  const boom = new Error("server error");

  it("passes a live answer through and holds it for its key", () => {
    expect(holdLastAnswer({ data: "a", error: undefined }, null, "k1")).toEqual({
      held: { key: "k1", data: "a" },
      data: "a",
    });
  });

  it("keeps the same held object when the answer is unchanged", () => {
    const held = { key: "k1", data: "a" };
    expect(
      holdLastAnswer({ data: "a", error: undefined }, held, "k1").held,
    ).toBe(held);
  });

  it("keeps the last answer for the same key while the read fails", () => {
    const held = { key: "k1", data: "a" };
    expect(holdLastAnswer({ data: undefined, error: boom }, held, "k1")).toEqual(
      { held, data: "a" },
    );
  });

  it("holds a null answer too (a real 'nothing saved')", () => {
    const held = { key: "k1", data: null };
    expect(
      holdLastAnswer<string | null>({ data: undefined, error: boom }, held, "k1")
        .data,
    ).toBeNull();
  });

  it("never shows another key's answer on a failure: it reads as loading", () => {
    const held = { key: "k1", data: "a" };
    expect(holdLastAnswer({ data: undefined, error: boom }, held, "k2")).toEqual(
      { held: null, data: undefined },
    );
  });

  it("a failure with nothing held reads as loading, not as an empty answer", () => {
    expect(
      holdLastAnswer({ data: undefined, error: boom }, null, "k1"),
    ).toEqual({ held: null, data: undefined });
  });

  it("loading (no error) passes undefined through, as useQuery does", () => {
    const held = { key: "k1", data: "a" };
    expect(
      holdLastAnswer({ data: undefined, error: undefined }, held, "k1"),
    ).toEqual({ held, data: undefined });
  });

  it("drops what it held when the read is skipped", () => {
    const held = { key: "k1", data: "a" };
    expect(
      holdLastAnswer({ data: undefined, error: undefined }, held, null),
    ).toEqual({ held: null, data: undefined });
  });
});
