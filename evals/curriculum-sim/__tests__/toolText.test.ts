/**
 * Pins the eval tool-call sanitizer: hallucinated tool-call text (the eval rig
 * binds no tools) must become a clean artifact marker, with no XML/JSON
 * scaffolding left behind, while normal prose is untouched.
 */
import { describe, expect, test } from "vitest";
import { sanitizeToolText, sanitizeTurns } from "../lib/toolText";
import { scholarVisibleTutorText } from "../../../convex/lib/curriculumJudge";

describe("sanitizeToolText", () => {
  test("well-formed XML invoke → image marker, no tags left", () => {
    const input = `Let me draw that for you!

<function_calls>
<invoke name="generate_image">
<parameter name="prompt">A colorful octopus diagram with three hearts labeled</parameter>
</invoke>
</function_calls>

Here it is!`;
    const out = sanitizeToolText(input);
    expect(out).toContain("[The tutor generated an image and showed it to the scholar here.]");
    expect(out).not.toMatch(/<\/?(?:function_calls|invoke|parameter)/);
    expect(out).toContain("Here it is!");
  });

  test("malformed/duplicated invokes collapse to one marker, no residue", () => {
    // Mirrors the real octopus-baked transcript: stray closers + repeats.
    const input = `<function_calls>
<invoke name="generate_image">
<parameter name="prompt">octopus hearts</parameter>
</invoke>
</parameter>
</invoke>
</function_calls>
<invoke name="generate_image">
<parameter name="prompt">octopus hearts again</parameter>
</invoke>
</function_calls>`;
    const out = sanitizeToolText(input);
    expect(out).not.toMatch(/<\/?(?:function_calls|invoke|parameter)/);
    // Consecutive identical markers are de-duped.
    const count = (out.match(/\[The tutor generated an image/g) ?? []).length;
    expect(count).toBe(1);
  });

  test("JSON-style call → marker (image and code)", () => {
    const img = sanitizeToolText(
      `Here you go: generate_image({"prompt": "a Roman arch", "width": 1024, "height": 768})`,
    );
    expect(img).toContain("[The tutor generated an image and showed it to the scholar here.]");
    expect(img).not.toContain("generate_image(");

    const code = sanitizeToolText(
      `Let's build it: create_code({"title": "Arch Builder", "prompt": "interactive arch"})`,
    );
    expect(code).toContain("interactive widget");
    expect(code).not.toContain("create_code(");
  });

  test("bracketed placeholder → image marker", () => {
    expect(sanitizeToolText("[Generating a Roman arch illustration...]")).toContain(
      "[The tutor generated an image",
    );
    expect(sanitizeToolText("*[generating now...]*")).toContain("[The tutor generated an image");
  });

  test("normal prose is unchanged", () => {
    const prose = "Great thinking! What do you notice about the wedge-shaped stones?";
    expect(sanitizeToolText(prose)).toBe(prose);
  });

  // Spikes 1 and 5 (2026-11-26): a call's input survived sanitizing, so a sim
  // kid read the tutor's dossier note about it and "saw" an image from its
  // prompt. None of the call's input may survive, however it was written.
  const NOTE = "Strong verbal confidence, jumps to answers fast.";
  const IMAGE_PROMPT = "a paper circle cut straight down the middle, same size and shape";

  test("an invoke with no closer leaves none of its input behind", () => {
    const out = sanitizeToolText(
      `What do you notice?\n\n<invoke name="generate_image">\n<parameter name="prompt">${IMAGE_PROMPT}`,
    );
    expect(out).toBe(
      "What do you notice?\n\n[The tutor generated an image and showed it to the scholar here.]",
    );
  });

  test("a complete call followed by a repeat cut off mid-prompt leaves one marker and no prompt", () => {
    // The spike-5 residue: a marker, then the cut-off prompt ("…safety sc").
    const out = sanitizeToolText(
      `<function_calls>\n<invoke name="generate_image">\n<parameter name="prompt">a circle</parameter>\n</invoke>\n<invoke name="generate_image">\n<parameter name="prompt">${IMAGE_PROMPT}. Small pair of child safety sc`,
    );
    expect(out).toBe("[The tutor generated an image and showed it to the scholar here.]");
  });

  test("stray parameter blocks outside an invoke are dropped, body and all", () => {
    const out = sanitizeToolText(
      `Try it.\n<parameter name="prompt">${IMAGE_PROMPT}</parameter>\n<parameter name="content">- ${NOTE}`,
    );
    expect(out).toBe("Try it.");
  });

  test("a JSON-style call is removed whole even when its text holds '})'", () => {
    const out = sanitizeToolText(
      `Look: generate_image({"prompt": "two halves (left and right) {same size})"}) What changed?`,
    );
    expect(out).toBe(
      "Look: [The tutor generated an image and showed it to the scholar here.] What changed?",
    );
  });

  test("an unclosed JSON-style call runs to the end of the turn", () => {
    const out = sanitizeToolText(`Nice.\n\nupdate_dossier({"content": "- ${NOTE}`);
    expect(out).toBe("Nice.\n\n[The tutor used a tool (update_dossier) here.]");
  });

  test("prose after a closed call survives, and re-sanitizing doesn't eat it", () => {
    const raw = `<invoke name="update_dossier"><parameter name="content">- ${NOTE}</parameter></invoke>\n\nNice! What is 47 + 38?`;
    const once = sanitizeToolText(raw);
    expect(once).toBe("[The tutor used a tool (update_dossier) here.]\n\nNice! What is 47 + 38?");
    // The harness stores sanitized text, and the judge sanitizes it again.
    expect(sanitizeToolText(once)).toBe(once);
    expect(scholarVisibleTutorText(once)).toBe("Nice! What is 47 + 38?");
  });

  test("any real tutor tool written as a JSON call is removed whole", () => {
    const out = sanitizeToolText(
      `Try this: suggest_physical_task({"task": "fold a paper square"}) Then tell me.`,
    );
    expect(out).toBe("Try this: [The tutor used a tool (suggest_physical_task) here.] Then tell me.");
    expect(sanitizeToolText(`Noted. functions.update_dossier({"content": "x"})`)).toBe(
      "Noted. [The tutor used a tool (update_dossier) here.]",
    );
  });

  test("code a tutor writes in a coding activity stays prose", () => {
    const code = 'In Python you can write make_dict({"a": 1}) to build one. Call fix_it({ and see what breaks.';
    expect(sanitizeToolText(code)).toBe(code);
  });

  test("made-up tool results are dropped", () => {
    const out = sanitizeToolText(
      `Here goes.\n<function_results>Image shows two equal halves</function_results>\nWhat do you see?`,
    );
    expect(out).toBe("Here goes.\n\nWhat do you see?");
  });

  test("prose that mentions a parameter tag keeps its words", () => {
    const prose = "In code, a <parameter> is an input to a function.";
    expect(sanitizeToolText(prose)).toContain("is an input to a function.");
  });

  test("a long run of spaces stays fast", () => {
    const started = Date.now();
    sanitizeToolText(`${" ".repeat(100_000)}x`);
    expect(Date.now() - started).toBeLessThan(500);
  });

  test("the scholar's view drops the dossier marker too, keeping the image marker", () => {
    const out = scholarVisibleTutorText(
      `Which piece is bigger?\n<invoke name="update_dossier"><parameter name="content">- ${NOTE}</parameter></invoke>\n<invoke name="generate_image"><parameter name="prompt">${IMAGE_PROMPT}</parameter></invoke>`,
    );
    expect(out).not.toContain(NOTE);
    expect(out).not.toContain(IMAGE_PROMPT);
    expect(out).not.toMatch(/update_dossier/);
    expect(out).toContain("Which piece is bigger?");
    expect(out).toContain("[The tutor generated an image");
  });

  test("sanitizeTurns maps over a transcript", () => {
    const turns = [
      { role: "tutor", content: "[Generating image...] look!" },
      { role: "scholar", content: "ok i see it" },
    ];
    const out = sanitizeTurns(turns);
    expect(out[0].content).toContain("[The tutor generated an image");
    expect(out[1].content).toBe("ok i see it");
  });
});
