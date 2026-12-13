import { describe, expect, it } from "vitest";
import { areaSkillCountLine, mathContextLine } from "./parentMathDisplay";

describe("areaSkillCountLine", () => {
  it("names each source only when it has skills", () => {
    expect(areaSkillCountLine(0, 0)).toBeNull();
    expect(areaSkillCountLine(12, 0)).not.toMatch(/placement/);
    expect(areaSkillCountLine(0, 4)).not.toMatch(/daily work/);
    expect(areaSkillCountLine(12, 4)).toMatch(/daily work.*placement/);
  });
});

describe("mathContextLine", () => {
  it("prints the server's school-day key as is, whatever the viewer's zone", () => {
    expect(mathContextLine("Kai", "2026-11-01")).toMatch(/since Nov 1$/);
    expect(mathContextLine("Kai", null)).not.toMatch(/since/);
  });
});
