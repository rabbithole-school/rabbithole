/**
 * The checked-in eval cast (scripts/cast.json) and the profile builder that
 * wrote it (lib/profileBuilder.ts): shape, positioning, and that the tutor
 * only ever sees the short dossier. No model calls.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { gradeNumber } from "../../../convex/lib/curriculumSimShared";
import {
  builderSteps,
  parseBuiltProfile,
  STEP_CRITIQUE,
  type ProfileSeed,
} from "../lib/profileBuilder";
import type { ScholarProfile, SimActivity } from "../lib/types";

// runTutor builds an SDK client at import; give it a dummy key. Nothing here
// sends a request.
vi.stubEnv("ANTHROPIC_API_KEY", "test-key-never-sent");
const { assembleTutorPrompt } = await import("../lib/runTutor");

const dir = join(__dirname, "..", "scripts");
const cast: ScholarProfile[] = JSON.parse(readFileSync(join(dir, "cast.json"), "utf8"));
const seeds: ProfileSeed[] = JSON.parse(readFileSync(join(dir, "cast-seeds.json"), "utf8"));
const activity: SimActivity = JSON.parse(readFileSync(join(dir, "halving-shapes.json"), "utf8"));

const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const BANNED =
  /\b(?:weak|shaky|struggl\w*|gives? up quickly|disorder|diagnos\w*|twice[- ]exceptional|2e|adhd|autis\w*|dyslex\w*|iq|test scores?|ethnic\w*|race|religio\w*|income|low[- ]income)\b/i;

describe("scripts/cast.json", () => {
  test("matches its seeds: same kids, grades, talk levels and archetypes", () => {
    expect(cast.map((p) => p.name)).toEqual(seeds.map((s) => s.name));
    for (const [i, p] of cast.entries()) {
      expect(p.grade).toBe(seeds[i].grade);
      expect(p.readingLevel).toBe(seeds[i].readingLevel);
      expect(p.archetype).toBe(seeds[i].archetype);
      expect(gradeNumber(p.grade), p.name).not.toBeNull();
    }
  });

  test("each kid has a short tutor dossier, a kid-only backstory and observable traits", () => {
    for (const p of cast) {
      expect(wordCount(p.dossier), p.name).toBeLessThanOrEqual(75);
      expect(p.backstory?.trim().length ?? 0, p.name).toBeGreaterThan(100);
      expect(p.traits.length, p.name).toBeGreaterThanOrEqual(5);
    }
  });

  test("no deficit, diagnostic or demographic language", () => {
    for (const p of cast) {
      const text = [p.dossier, p.backstory ?? "", ...p.traits].join(" ");
      expect(text.match(BANNED)?.[0] ?? null, p.name).toBeNull();
    }
  });

  test("the tutor sees the dossier and never the backstory or traits", () => {
    for (const p of cast) {
      for (const first of [true, false]) {
        const prompt = assembleTutorPrompt(p, activity, first, true);
        expect(prompt, p.name).toContain(p.dossier);
        expect(prompt, p.name).not.toContain(p.backstory!);
        for (const trait of p.traits) expect(prompt, p.name).not.toContain(trait);
      }
    }
  });
});

describe("profile builder", () => {
  const seed: ProfileSeed = {
    name: "Wren",
    grade: "Grade 3",
    readingLevel: "Grade 4",
    archetype: "careful-checker",
    pronouns: "she/her",
    sketch: "Checks everything twice.",
    misconception: { pattern: "DROPPED_CARRY" },
  };
  const built = {
    name: "Someone Else",
    grade: "Grade 9",
    dossier: "Wren checks her work and wants a reason before she commits.",
    backstory: "Wren likes tide pools. ".repeat(10),
    traits: ["a", "b", "c", "d", "e"],
  };

  test("runs build, specific, critique and compress, in that order", () => {
    const steps = builderSteps(seed);
    expect(steps).toHaveLength(4);
    expect(steps[0]).toContain("Archetype: careful-checker");
    expect(steps[2]).toBe(STEP_CRITIQUE);
    expect(STEP_CRITIQUE).toMatch(/stereotypes/);
    expect(steps[3]).toMatch(/"backstory"/);
  });

  test("keeps the seed's fixed fields whatever the model wrote", () => {
    const p = parseBuiltProfile("```json\n" + JSON.stringify(built) + "\n```", seed);
    expect(p.name).toBe("Wren");
    expect(p.grade).toBe("Grade 3");
    expect(p.readingLevel).toBe("Grade 4");
    expect(p.archetype).toBe("careful-checker");
    expect(p.misconception).toEqual({ pattern: "DROPPED_CARRY" });
    expect(p.backstory).toContain("tide pools");
  });

  test("rejects a profile with too few traits, no backstory or a long dossier", () => {
    expect(() => parseBuiltProfile(JSON.stringify({ ...built, traits: ["a"] }), seed)).toThrow(/traits/);
    expect(() => parseBuiltProfile(JSON.stringify({ ...built, backstory: "" }), seed)).toThrow(/backstory/);
    expect(() =>
      parseBuiltProfile(JSON.stringify({ ...built, dossier: "word ".repeat(90) }), seed),
    ).toThrow(/dossier/);
  });
});
