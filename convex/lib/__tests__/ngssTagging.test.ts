import { describe, expect, test } from "vitest";
import { NGSS_STANDARDS } from "../../ngssData";
import { NGSS_K8 } from "../ngssK8";
import { NGSS_CODE, ngssSystemText, ngssUserMessage, parseNgssTags } from "../ngssTagging";

const K8_GRADES = new Set(["K", "1", "2", "3", "4", "5", "6", "7", "8"]);
const importedK8 = NGSS_STANDARDS.filter(
  (s) => s.isLeaf && s.gradeLevels.some((g) => K8_GRADES.has(g)),
).map((s) => s.notation);
// Not in the imported dataset yet; the tagger offers them and the mapper skips them.
const NOT_IMPORTED = ["K-2-ETS1-1", "K-2-ETS1-2", "K-2-ETS1-3", "3-5-ETS1-1", "3-5-ETS1-2", "3-5-ETS1-3"];

describe("the K–8 expectation list the tagger reads", () => {
  test("holds every imported K–8 expectation plus the six elementary engineering ones", () => {
    const codes = NGSS_K8.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.every((c) => NGSS_CODE.test(c))).toBe(true);
    expect([...codes].sort()).toEqual([...importedK8, ...NOT_IMPORTED].sort());
  });

  test("puts every expectation in the cached system text", () => {
    const text = ngssSystemText();
    for (const e of NGSS_K8) expect(text).toContain(`${e.code} | ${e.expectation}`);
  });
});

describe("parseNgssTags", () => {
  const asked = new Set(["a", "b", "c"]);

  test("keeps listed codes that come with quoted evidence", () => {
    const out = parseNgssTags(
      {
        notes: [
          { noteId: "a", tags: [{ code: "3-LS4-3", evidence: "explained why fish live where they do" }] },
          { noteId: "b", tags: [] },
        ],
      },
      asked,
    );
    expect(out.get("a")).toEqual(["3-LS4-3"]);
    expect(out.get("b")).toEqual([]);
    expect(out.has("c")).toBe(false);
  });

  test("drops unknown codes, empty evidence, repeats and notes nobody asked about", () => {
    const out = parseNgssTags(
      {
        notes: [
          {
            noteId: "a",
            tags: [
              { code: "3-LS9-9", evidence: "made up" },
              { code: "4-PS3-2", evidence: "  " },
              { code: "MS-PS1-2", evidence: "mixed baking soda and vinegar" },
              { code: "MS-PS1-2", evidence: "again" },
            ],
          },
          { noteId: "zzz", tags: [{ code: "MS-PS1-2", evidence: "x" }] },
        ],
      },
      asked,
    );
    expect(out.get("a")).toEqual(["MS-PS1-2"]);
    expect(out.has("zzz")).toBe(false);
  });

  test("returns nothing for a missing or malformed call", () => {
    expect(parseNgssTags(null, asked).size).toBe(0);
    expect(parseNgssTags({ notes: "nope" }, asked).size).toBe(0);
  });
});

test("the user message lists every note by id", () => {
  const msg = ngssUserMessage([
    { id: "obs1", conceptLabel: "Buoyancy", domain: "science", masteryLevel: 3, evidenceSummary: "Predicted the clay boat floats." },
  ]);
  expect(msg).toContain("[obs1] Buoyancy (science, Bloom 3.0): Predicted the clay boat floats.");
});
