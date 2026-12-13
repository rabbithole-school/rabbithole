import { describe, expect, it, vi } from "vitest";

import { ownerOnlyAppStatePersist } from "./appStateOwnerPersist";

describe("ownerOnlyAppStatePersist", () => {
  it("saves through the writer for the session's owner", async () => {
    const write = vi.fn(async (_update: { patch: Record<string, unknown> }) => "saved");
    const persist = ownerOnlyAppStatePersist(true, write);
    await expect(persist({ patch: { a: 1 } })).resolves.toBe("saved");
    expect(write).toHaveBeenCalledWith({ patch: { a: 1 } });
  });

  it("never calls the writer for a non-owner", async () => {
    const write = vi.fn(async (_update: Record<string, unknown>) => "saved");
    const persist = ownerOnlyAppStatePersist(false, write);
    await persist({ patch: { a: 1 } });
    await persist({ actionResult: { requestId: "r" } });
    expect(write).not.toHaveBeenCalled();
  });
});
