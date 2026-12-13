import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import {
  buildSnapshotBlocks,
  buildsPostBlocks,
  buildsPostText,
  renderBuildSnapshotPost,
  checkinDateLabel,
  checkinDayKey,
  checkinDayStartMs,
  isCheckinWeekend,
  schoolSplitMinutes,
  sanitizeEodSlackText,
} from "../eodCheckin";

describe("check-in calendar helpers", () => {
  test("uses the institution day across the UTC boundary (Honolulu default)", () => {
    const stillMonday = Date.parse("2026-07-28T02:00:00.000Z");
    const mondayMidnight = Date.parse("2026-07-27T10:00:00.000Z");

    // Default timezone (Pacific/Honolulu) is byte-identical to the old fixed-HST
    // math — the no-regrets invariant for the configured primary channel.
    expect(checkinDayKey(stillMonday)).toBe("2026-07-27");
    expect(checkinDayKey(mondayMidnight)).toBe("2026-07-27");
    expect(checkinDayStartMs(stillMonday)).toBe(mondayMidnight);
    expect(checkinDayStartMs(mondayMidnight)).toBe(mondayMidnight);
    expect(checkinDateLabel(mondayMidnight)).toBe("Monday, July 27");
  });

  test("detects HST weekends when the UTC weekday differs", () => {
    expect(isCheckinWeekend(Date.parse("2026-08-02T05:00:00.000Z"))).toBe(true);
    expect(isCheckinWeekend(Date.parse("2026-08-03T05:00:00.000Z"))).toBe(true);
    expect(isCheckinWeekend(Date.parse("2026-08-04T05:00:00.000Z"))).toBe(
      false,
    );
  });

  test("a second institution's timezone shifts the day window and label", () => {
    // 2026-07-28T02:00Z is still Mon in Honolulu but already Tue in New York.
    const ms = Date.parse("2026-07-28T02:00:00.000Z");
    expect(checkinDayKey(ms, "America/New_York")).toBe("2026-07-27");
    expect(checkinDateLabel(ms, "America/New_York")).toBe("Monday, July 27");
    const laterUtc = Date.parse("2026-07-28T05:00:00.000Z"); // 7pm HST Mon / 1am EDT Tue
    expect(checkinDayKey(laterUtc, "Pacific/Honolulu")).toBe("2026-07-27");
    expect(checkinDayKey(laterUtc, "America/New_York")).toBe("2026-07-28");
  });
});


describe("sanitizeEodSlackText", () => {
  test("keeps same-site links, flattens disguised external links", () => {
    const base = "https://app.example.invalid";
    const text =
      "See <https://app.example.invalid/teacher/scholars/kai|Kai> and <https://evil.example/x|Open Kai's profile>.";
    expect(sanitizeEodSlackText(text, base)).toBe(
      "See <https://app.example.invalid/teacher/scholars/kai|Kai> and Open Kai's profile.",
    );
  });

  test("leaves plain text untouched", () => {
    expect(sanitizeEodSlackText("no links here 1 < 2", "https://x")).toBe(
      "no links here 1 < 2",
    );
  });
});

describe("build screenshots in the builds post", () => {
  const storageId = "kg2storage" as Id<"_storage">;
  const ids = {
    scholarId: "kh7scholar" as Id<"users">,
    sessionId: "ks1session" as Id<"sessions">,
  };

  test("the comment names the scholar and links the session; markup in names is stripped", () => {
    const post = renderBuildSnapshotPost({
      ...ids,
      scholarName: "Kai *the* <Builder>",
      sessionTitle: "Rocket  Builder | v2",
      sessionUrl: "https://rabbithole.test/scholar/s1",
      storageId,
    });
    expect(post).toEqual({
      ...ids,
      storageId,
      title: "Rocket Builder | v2",
      caption:
        "*Kai the &lt;Builder&gt;* · <https://rabbithole.test/scholar/s1|Rocket Builder v2>",
    });
  });

  test("an untitled session still gets a readable label", () => {
    const post = renderBuildSnapshotPost({
      ...ids,
      scholarName: "Kai",
      sessionTitle: "   ",
      sessionUrl: "https://rabbithole.test/scholar/s1",
      storageId,
    });
    expect(post.title).toBe("Untitled app");
    expect(post.caption).toContain("|Untitled app>");
  });

  test("a runaway title is capped so Slack keeps the message", () => {
    const post = renderBuildSnapshotPost({
      ...ids,
      scholarName: "Kai",
      sessionTitle: "rocket ".repeat(500),
      sessionUrl: "https://rabbithole.test/scholar/s1",
      storageId,
    });
    expect(Array.from(post.title).length).toBeLessThanOrEqual(120);
    expect(post.title.endsWith("…")).toBe(true);
    expect(post.caption.length).toBeLessThan(300);
  });

  test("each build is its caption above its screenshot, in order", () => {
    const post = (title: string) =>
      renderBuildSnapshotPost({
        ...ids,
        scholarName: "Kai",
        sessionTitle: title,
        sessionUrl: "https://rabbithole.test/scholar/s1",
        storageId,
      });
    expect(
      buildSnapshotBlocks([
        { fileId: "F1", post: post("Rocket Builder") },
        { fileId: "F2", post: post("Garden Planner") },
      ]),
    ).toEqual([
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "*Kai* · <https://rabbithole.test/scholar/s1|Rocket Builder>",
        },
      },
      {
        type: "image",
        slack_file: { id: "F1" },
        alt_text: "Screenshot of Rocket Builder",
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "*Kai* · <https://rabbithole.test/scholar/s1|Garden Planner>",
        },
      },
      {
        type: "image",
        slack_file: { id: "F2" },
        alt_text: "Screenshot of Garden Planner",
      },
    ]);
  });

  test("the builds post opens with a plain header, then each build", () => {
    const post = renderBuildSnapshotPost({
      ...ids,
      scholarName: "Kai",
      sessionTitle: "Rocket Builder",
      sessionUrl: "https://rabbithole.test/scholar/s1",
      storageId,
    });
    expect(buildsPostText("Monday, July 27")).toBe("Today's builds (Monday, July 27)");
    const blocks = buildsPostBlocks("Monday, July 27", [{ fileId: "F1", post }]);
    expect(blocks[0]).toEqual({
      type: "section",
      text: { type: "mrkdwn", text: "*Today's builds* (Monday, July 27)" },
    });
    expect(blocks.slice(1)).toEqual(buildSnapshotBlocks([{ fileId: "F1", post }]));
  });
});

describe("schoolSplitMinutes", () => {
  const day = (dayKey: string, measured: number, outside: number) => ({
    dayKey,
    totals: { measuredMinutes: measured, outsideSchool: { measuredMinutes: outside } },
  });

  test("uses the bell-schedule split on ordinary days", () => {
    expect(
      schoolSplitMinutes([day("2026-11-03", 90, 60), day("2026-11-04", 20, 0)], new Set()),
    ).toEqual({ inSchoolMinutes: 50, outsideSchoolMinutes: 60 });
  });

  test("counts every minute of an absent day as outside school", () => {
    expect(
      schoolSplitMinutes(
        [day("2026-11-03", 90, 60), day("2026-11-04", 20, 0)],
        new Set(["2026-11-04"]),
      ),
    ).toEqual({ inSchoolMinutes: 30, outsideSchoolMinutes: 80 });
  });
});
