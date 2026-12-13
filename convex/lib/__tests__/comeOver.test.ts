import { describe, expect, test } from "vitest";
import {
  OBSERVER_TOOL,
  buildObserverUserMessage,
  comeOverSilencesChatAlerts,
  parseComeOver,
  parseObserverResponse,
  resolveComeOver,
  type ObserverHistoryMessage,
} from "../observerShared";
import { buildComeOverMessage } from "../../comeOverAlert";

/**
 * "Does an adult need to come over?" (prompts.ts section 1e): the tool
 * contract, the parse boundary, and the gate a yes must pass before it pages
 * a teacher (convex/comeOverAlert.ts). All transcript text here is invented.
 */

describe("the observer tool asks the come-over question", () => {
  const schema = OBSERVER_TOOL.input_schema as unknown as {
    required: string[];
    properties: Record<string, { required?: string[]; properties?: Record<string, unknown> }>;
  };

  test("comeOver is required on every pass and the on-task score is gone", () => {
    expect(schema.required).toContain("comeOver");
    expect(schema.properties.comeOver.required).toEqual(["answer"]);
    expect(Object.keys(schema.properties.comeOver.properties ?? {}).sort()).toEqual(
      ["answer", "quote", "why"],
    );
    expect(schema.properties.pulse.required).not.toContain("onTaskScore");
    expect(schema.properties.pulse.properties).not.toHaveProperty("onTaskScore");
  });
});

describe("the header tells the observer when an app activity has no app", () => {
  const header = (appMissing?: boolean) =>
    buildObserverUserMessage("SCHOLAR: hi", [], [], [], {
      scholarName: "Ana",
      scholarId: "s1",
      title: "Tide Pool Game",
      unitContext: null,
      ...(appMissing !== undefined ? { appMissing } : {}),
    });

  test("only an app activity with no app gets the line", () => {
    expect(header(true)).toContain("## App: none yet.");
    expect(header(false)).not.toContain("## App:");
    expect(header()).not.toContain("## App:");
  });
});

describe("parseComeOver", () => {
  test("reads yes and no, whatever the case or spacing", () => {
    expect(parseComeOver({ answer: "no" })).toEqual({ answer: "no" });
    expect(parseComeOver({ answer: " No " })).toEqual({ answer: "no" });
    expect(parseComeOver({ answer: "YES", why: "w", quote: "q" })).toEqual({
      answer: "yes",
      why: "w",
      quote: "q",
    });
  });

  test("accepts a boolean answer", () => {
    expect(parseComeOver({ answer: true, why: "w", quote: "q" })?.answer).toBe("yes");
    expect(parseComeOver({ answer: false })).toEqual({ answer: "no" });
  });

  test("a no drops any why and quote the model added anyway", () => {
    expect(parseComeOver({ answer: "no", why: "w", quote: "q" })).toEqual({
      answer: "no",
    });
  });

  test("trims a yes's fields and omits empty ones", () => {
    expect(parseComeOver({ answer: "yes", why: "  They have no feeder.  ", quote: "   " })).toEqual({
      answer: "yes",
      why: "They have no feeder.",
    });
  });

  test("anything that is not a yes or a no reads as no answer", () => {
    expect(parseComeOver(undefined)).toBeUndefined();
    expect(parseComeOver(null)).toBeUndefined();
    expect(parseComeOver("yes")).toBeUndefined();
    expect(parseComeOver({})).toBeUndefined();
    expect(parseComeOver({ answer: "maybe" })).toBeUndefined();
  });
});

describe("parseObserverResponse — comeOver", () => {
  const pulse = {
    engagementScore: 0.5,
    complexityLevel: 0.5,
    topics: [],
    learningIndicators: [],
    concernFlags: [],
    summary: "s",
    pulseScore: 3,
  };
  const parse = (extra: Record<string, unknown>) =>
    parseObserverResponse([
      {
        type: "tool_use",
        input: {
          pulse,
          observations: [],
          sessionSignals: [],
          crossDomainConnections: [],
          seeds: [],
          ...extra,
        },
      },
    ]);

  test("carries a yes through with its why and quote", () => {
    const result = parse({
      comeOver: { answer: "yes", why: "They have no feeder.", quote: "there is no feeder here" },
    });
    expect(result?.comeOver).toEqual({
      answer: "yes",
      why: "They have no feeder.",
      quote: "there is no feeder here",
    });
  });

  test("a missing answer stays undefined, and the pulse carries no on-task score", () => {
    const result = parse({});
    expect(result?.comeOver).toBeUndefined();
    expect(result?.pulse).not.toHaveProperty("onTaskScore");
  });
});

describe("resolveComeOver", () => {
  const T0 = 1_000_000;
  const history: ObserverHistoryMessage[] = [
    { sourceRole: "user", role: "user", content: "can we watch birds outside", createdAt: T0, inputModality: "typed" },
    { sourceRole: "assistant", role: "assistant", content: "Look at the feeder and count visits.", createdAt: T0 + 1 },
    { sourceRole: "user", role: "user", content: "there is no feeder here", createdAt: T0 + 2, inputModality: "typed" },
    { sourceRole: "user", role: "user", content: "i am so tired of this", createdAt: T0 + 3, inputModality: "spoken" },
  ];
  const yes = (quote: string | undefined, why: string | undefined = "They have no feeder.") => ({
    answer: "yes" as const,
    ...(why !== undefined ? { why } : {}),
    ...(quote !== undefined ? { quote } : {}),
  });

  test("no answer and a no never page", () => {
    expect(resolveComeOver(undefined, history, null)).toEqual({ raise: false, reason: "absent" });
    expect(resolveComeOver({ answer: "no" }, history, null)).toEqual({ raise: false, reason: "no" });
  });

  test("a yes needs a why and a quote", () => {
    expect(resolveComeOver(yes("there is no feeder here", ""), history, null)).toEqual({
      raise: false,
      reason: "no_why",
    });
    expect(resolveComeOver(yes(undefined), history, null)).toEqual({
      raise: false,
      reason: "no_quote",
    });
  });

  test("no quote, no page: the quote must be the scholar's own words in the window", () => {
    // Words nobody wrote.
    expect(resolveComeOver(yes("i give up"), history, null)).toEqual({
      raise: false,
      reason: "ungrounded",
    });
    // The tutor's words are never the child's.
    expect(resolveComeOver(yes("Look at the feeder"), history, null)).toEqual({
      raise: false,
      reason: "ungrounded",
    });
  });

  test("a grounded, new quote pages, with the why trimmed", () => {
    const decision = resolveComeOver(
      yes("there is no feeder here", "  They have no feeder.  "),
      history,
      null,
    );
    expect(decision).toMatchObject({
      raise: true,
      why: "They have no feeder.",
      quote: { excerpt: "there is no feeder here", inputModality: "typed" },
    });
  });

  test("a quote from a spoken line carries its modality, so the page can say so", () => {
    const decision = resolveComeOver(yes("i am so tired of this"), history, null);
    expect(decision.raise && decision.quote.inputModality).toBe("spoken");
  });

  test("a moment an earlier page already covered never pages again", () => {
    // The last alerting pass read through T0 + 2: the feeder line is old news.
    expect(resolveComeOver(yes("there is no feeder here"), history, T0 + 2)).toEqual({
      raise: false,
      reason: "stale",
    });
    // A newer line still pages.
    expect(resolveComeOver(yes("i am so tired of this"), history, T0 + 2).raise).toBe(true);
  });

  test.each([
    ["a leading …", "…there is no feeder here"],
    ["a leading ...", "...there is no feeder here"],
    ["a trailing …", "there is no feeder here…"],
    ["a trailing ...", "there is no feeder here..."],
    ["quote marks", "“there is no feeder here”"],
  ])("a quote framed with %s is still checked for staleness", (_label, quote) => {
    expect(resolveComeOver(yes(quote), history, T0 + 2)).toEqual({
      raise: false,
      reason: "stale",
    });
    // Without a watermark the same quote pages, trimmed to the child's words.
    expect(resolveComeOver(yes(quote), history, null)).toMatchObject({
      raise: true,
      why: "They have no feeder.",
      quote: { excerpt: "there is no feeder here", inputModality: "typed" },
    });
  });

  test("a page carries the time the child wrote, so school hours are judged then", () => {
    expect(resolveComeOver(yes("there is no feeder here"), history, null)).toMatchObject({
      raise: true,
      quote: { turnAt: T0 + 2 },
    });
  });

  test("an undated scholar turn counts as new", () => {
    const undated: ObserverHistoryMessage[] = [
      { sourceRole: "user", role: "user", content: "there is no feeder here" },
    ];
    expect(resolveComeOver(yes("there is no feeder here"), undated, T0 + 99).raise).toBe(true);
  });

  test("a quote that repeats in a newer line pages, labelled by that newer line", () => {
    const repeated: ObserverHistoryMessage[] = [
      ...history,
      { sourceRole: "user", role: "user", content: "there is no feeder here!!", createdAt: T0 + 9, inputModality: "spoken" },
    ];
    const decision = resolveComeOver(yes("there is no feeder here"), repeated, T0 + 2);
    expect(decision.raise && decision.quote.inputModality).toBe("spoken");
  });
});

describe("resolveComeOver — the quote must stand on its own", () => {
  const T0 = 1_000_000;
  const turn = (content: string, at: number): ObserverHistoryMessage => ({
    sourceRole: "user",
    role: "user",
    content,
    createdAt: T0 + at,
    inputModality: "typed",
  });
  const history = [
    turn("I know the answer already", 0),
    turn("ok fine i guess", 1),
    turn("Create it!", 2),
    turn("help", 3),
    turn("that is unbelievable honestly", 4),
  ];
  const yes = (quote: string) => ({ answer: "yes" as const, why: "They need a hand.", quote });

  test("matches whole words only, so a quote can't start or end inside a word", () => {
    // "now the answer" sits inside "know the answer", but not as words.
    expect(resolveComeOver(yes("now the answer"), history, null)).toEqual({
      raise: false,
      reason: "ungrounded",
    });
    expect(resolveComeOver(yes("know the answer"), history, null).raise).toBe(true);
  });

  test("a fragment shorter than three words and twelve characters is dropped", () => {
    expect(resolveComeOver(yes("ok fine"), history, null)).toEqual({
      raise: false,
      reason: "short_quote",
    });
    expect(resolveComeOver(yes("ok"), history, null)).toEqual({
      raise: false,
      reason: "short_quote",
    });
    // Three words, or twelve characters, is enough.
    expect(resolveComeOver(yes("ok fine i"), history, null).raise).toBe(true);
    expect(resolveComeOver(yes("unbelievable"), history, null).raise).toBe(true);
  });

  test("a short quote counts when it is the child's whole line of two words or more", () => {
    expect(resolveComeOver(yes("Create it"), history, null)).toMatchObject({
      raise: true,
      why: "They need a hand.",
      quote: { excerpt: "Create it", inputModality: "typed" },
    });
    expect(resolveComeOver(yes("Create it!"), history, null).raise).toBe(true);
    // One word is too little, even as a whole line.
    expect(resolveComeOver(yes("help"), history, null)).toEqual({
      raise: false,
      reason: "short_quote",
    });
  });

  test("a short whole line already paged about stays stale", () => {
    expect(resolveComeOver(yes("Create it"), history, T0 + 4)).toEqual({
      raise: false,
      reason: "stale",
    });
  });
});

describe("comeOverSilencesChatAlerts", () => {
  test("only a come-over page that went out on this pass holds back the stuck and overwhelm notes", () => {
    expect(comeOverSilencesChatAlerts("posted")).toBe(true);
    // A page deduped from earlier (up to 12 hours old) told the teacher
    // nothing new, so a new stuck or overwhelm note still posts.
    expect(comeOverSilencesChatAlerts("already_posted")).toBe(false);
    // Off-hours the page is only recorded, so the teacher heard nothing.
    expect(comeOverSilencesChatAlerts("recorded")).toBe(false);
    expect(comeOverSilencesChatAlerts("skipped")).toBe(false);
    expect(comeOverSilencesChatAlerts("failed")).toBe(false);
    expect(comeOverSilencesChatAlerts(null)).toBe(false);
  });
});

describe("buildComeOverMessage", () => {
  test("who, where, why and the child's words, with the teacher mentioned", () => {
    expect(
      buildComeOverMessage({
        scholarName: "Ana Reyes",
        where: "Watch a Bird Feeder",
        why: "The task needs a bird feeder to watch, and they don't have one",
        evidence: { quote: "there is no feeder here" },
        teacherSlackUserId: "U123ABC",
      }),
    ).toEqual({
      title: "Ana Reyes may need you in “Watch a Bird Feeder”",
      body:
        "<@U123ABC> The task needs a bird feeder to watch, and they don't have one.\n" +
        "Ana wrote “there is no feeder here”.",
    });
  });

  test("marks a spoken quote as voice typing", () => {
    const { body } = buildComeOverMessage({
      scholarName: "Ana Reyes",
      where: "Watch a Bird Feeder",
      why: "They are worn out.",
      evidence: { quote: "i am so tired", spoken: true },
    });
    expect(body).toBe(
      "They are worn out.\nAna said, through voice typing (so it may be misheard), “i am so tired”.",
    );
  });

  test("mentions only a real Slack member id, and escapes Slack markup", () => {
    const { title, body } = buildComeOverMessage({
      scholarName: "Ana <b>",
      where: "A & B",
      why: "Line one\nline two",
      evidence: { quote: "<@U999> hi" },
      teacherSlackUserId: "not-an-id",
    });
    expect(title).toBe("Ana &lt;b&gt; may need you in “A &amp; B”");
    expect(body).toBe("Line one line two.\nAna wrote “&lt;@U999&gt; hi”.");
  });

  test("falls back to a neutral name", () => {
    const { title } = buildComeOverMessage({
      scholarName: "  ",
      where: "Watch a Bird Feeder",
      why: "w",
      evidence: { quote: "q" },
    });
    expect(title).toBe("A scholar may need you in “Watch a Bird Feeder”");
  });
});
