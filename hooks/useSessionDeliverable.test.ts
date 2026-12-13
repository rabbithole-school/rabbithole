// @vitest-environment jsdom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useMutation, useQuery } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { Id } from "@/convex/_generated/dataModel";
import { toaster } from "@/lib/toaster";
import { SEND_APP_SENT } from "@/shared/finishAndSend";
import { useSessionDeliverable } from "./useSessionDeliverable";

vi.mock("convex/react", () => ({
  useMutation: vi.fn(),
  useQuery: vi.fn(),
}));
vi.mock("@/components/artifactSaveRegistry", () => ({
  flushAllArtifactSaves: vi.fn(async () => {}),
}));
vi.mock("@/lib/toaster", () => ({
  toaster: { success: vi.fn(), error: vi.fn() },
}));

const submit = vi.fn<(args: unknown) => Promise<string>>();
const startRubricCheck = vi.fn();
const sessionId = "session1" as Id<"sessions">;
const artifactId = "artifact1" as Id<"artifacts">;
const sentNotice = { title: SEND_APP_SENT.title, description: SEND_APP_SENT.body };

const captured: { current: ReturnType<typeof useSessionDeliverable> | null } = {
  current: null,
};
let root: Root;

function Probe() {
  const result = useSessionDeliverable({
    sessionId,
    session: { _id: sessionId, activityId: "activity1" as Id<"activities"> },
  });
  useEffect(() => {
    captured.current = result;
  });
  return null;
}

const prepareSubmit = (
  args: Parameters<ReturnType<typeof useSessionDeliverable>["prepareSubmit"]>[0],
) => captured.current!.prepareSubmit(args);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(useQuery).mockImplementation(((ref: FunctionReference<"query">) =>
    getFunctionName(ref) === "activities:getPublic"
      ? { _id: "activity1", title: "Build a game" }
      : null) as typeof useQuery);
  vi.mocked(useMutation).mockImplementation(((ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (name === "deliverables:submit") return submit;
    if (name === "sessions:startRubricCheck") return startRubricCheck;
    return vi.fn();
  }) as unknown as typeof useMutation);
  submit.mockResolvedValue("deliverable1");
  const container = document.createElement("div");
  root = createRoot(container);
  act(() => root.render(createElement(Probe)));
});

afterEach(() => {
  act(() => root.unmount());
  vi.clearAllMocks();
});

describe("a send-only hand-in", () => {
  test("tells the scholar it reached the teacher, every time it lands", async () => {
    for (let i = 0; i < 2; i++) {
      await expect(
        prepareSubmit({ artifactId, shouldCheck: false, sentNotice }),
      ).resolves.toBeNull();
    }
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ artifactId, intent: "send" }),
    );
    expect(toaster.success).toHaveBeenCalledTimes(2);
    expect(toaster.success).toHaveBeenLastCalledWith(sentNotice);
    expect(toaster.error).not.toHaveBeenCalled();
  });

  test("a failed send says so and never claims it was sent", async () => {
    submit.mockRejectedValueOnce(new Error("offline"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await prepareSubmit({ artifactId, shouldCheck: false, sentNotice });
    expect(toaster.success).not.toHaveBeenCalled();
    expect(toaster.error).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't send your work" }),
    );
  });

  test("a caller that passes no notice keeps its old, quiet behavior", async () => {
    await prepareSubmit({ artifactId, shouldCheck: false });
    expect(toaster.success).not.toHaveBeenCalled();
  });
});

test("the receipt reads as a snapshot, never a finish", () => {
  const words = Object.values(SEND_APP_SENT).join(" ").toLowerCase();
  expect(words).toContain("keep building");
  expect(words).not.toMatch(/finish|complete|done|lock/);
});
