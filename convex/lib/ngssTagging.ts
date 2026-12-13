/**
 * The standards tagger's prompt, tool and parsing: links a scholar's mastery
 * notes to the NGSS performance expectations they give evidence about. It is
 * the tagger's only pass since the math/ELA pass was removed (Dec 2026).
 *
 * Pure prompt, tool and parsing code, so the action (convex/standardsMapper.ts)
 * and the eval (evals/standards-tagging) run exactly the same thing.
 *
 * Why it was rebuilt (Dec 2026): scored against hand-checked labels on 100
 * real notes (evals/standards-tagging), 19% of the shared tagger's science tags
 * were right. That tagger ran on Haiku, offered only the expectations within a
 * few grades of the scholar's talk level (so a gifted scholar's work could not
 * count at their own grade), and kept a tag whenever an expectation was in the
 * right topic area. This pass offers every K–8 expectation with NGSS's
 * clarification statement and asks the model to quote the words that show the
 * idea; a tag that comes back with no evidence is dropped (the quote itself
 * isn't checked against the note). Opus 5.5 at low effort scored best: on 60
 * notes the prompt was never tuned on, 79% of its tags were right (against 20%
 * before) and it found 71% of the notes that show an expectation (against 29%).
 * Sonnet 5.5 was as careful but found far fewer; Haiku stayed wrong about a
 * third of the time.
 *
 * Tightened Dec 10 2026 after an audit of every science tag in prod: the
 * rules for things the child made, food chains, agreeing with the tutor, DNA
 * and binary, and dreams name the patterns behind the wrong tags. Against that
 * audit, 93–94% of the tags it keeps are good (90% before); see the eval's
 * README.
 */

import { MODELS } from "./models";
import { NGSS_K8, type NgssExpectation } from "./ngssK8";

export const NGSS_TAG_MODEL = MODELS.OPUS_5_5;
export const NGSS_TAG_EFFORT = "low" as const;
export const NGSS_TAG_BATCH = 15;
// Opus 5.5 always thinks; a batch used about 650 output tokens in the eval.
export const NGSS_TAG_MAX_TOKENS = 8192;
export const NGSS_TAG_TOOL_NAME = "record_ngss_tags" as const;

/** Matches an NGSS performance-expectation code (3-LS2-1, MS-ETS1-4, K-2-ETS1-1). */
export const NGSS_CODE = /^(?:K|[1-5]|MS|HS|K-2|3-5)-(?:PS|LS|ESS|ETS)\d-\d+$/;

export type NgssNote = {
  id: string;
  conceptLabel: string;
  domain: string;
  masteryLevel: number;
  evidenceSummary: string;
};

const INSTRUCTIONS = `You link short notes about a child's learning to the NGSS science performance expectations they give evidence about.

Each note was written after a gifted elementary child's session with an AI tutor. It names a concept, a domain, a Bloom level (0–5) and what the child said or did. For each note, decide which expectations from the list below the note shows the child engaging with. A teacher will see these tags as "the science ideas this child has worked on", so a wrong tag misleads them, and a missing tag hides work the child did.

Rules:
- Tag an expectation when its science idea is in the note. Read its clarification statement to see what the idea covers. A note on a different idea in the same topic gets no tag: a food-web note doesn't show how matter cycles unless it is about matter or nutrients moving, and a note on adaptations doesn't show inheritance from parents.
- How deep the child got doesn't matter here. A brief answer, a recalled fact, or an idea the tutor prompted still counts when it is the expectation's idea. Only agreeing with a fact the tutor stated, with nothing of the child's own, doesn't count. The Bloom level records how far they got.
- A wrong idea counts too. When a note records a misconception or a mistaken belief, tag the expectation whose idea the child got wrong (plants eat soil: where plants get the materials they grow from; heavier things fall faster: forces and motion). Its low level records that it isn't met. Don't skip a note because the child was wrong, or because the tutor corrected them afterwards.
- The practice doesn't have to match. A child who reasons through an idea in conversation shows it, even when the expectation says "plan an investigation" or "develop a model". The same goes for ideas the child uses while building a game, simulation or machine: making a ball roll slower on grass than on ice is friction and forces.
- Something the child made (a drawing, a model, a game, an app) shows an idea when the note says what the child thought about how something works or what a part does, or when its labels are the idea itself (the stages of the water cycle). How it looks, parts named with nothing about what they do, or numbers typed into a game aren't enough.
- A food chain or web in the right order, or producers and consumers labelled, shows the chain itself. How energy or matter moves, and how one organism or change affects the others, need the child to say something about them.
- Engineering design expectations need the child to define a problem with criteria or constraints, compare solutions, or test a design and improve it, in any build, game or invention.
- The child's grade doesn't matter. Tag whichever expectation fits, kindergarten through middle school. If one idea fits an elementary and a middle-school expectation equally, tag both. Two ideas have no K–8 expectation and get no tag: relatedness argued from DNA or genes (MS-LS4-2 is about body structures), and writing or decoding letters in binary (4-PS4-3 and MS-PS4-3 are about comparing ways to send information as patterns).
- Notes about math, reading, writing, coding, art, history, how an app looks, the child's interests, or their own dreams and feelings get no tag unless they show a science idea. A calculation on numbers from a science topic shows the math unless the child uses it to explain something about the world. Notes about a scientific practice alone (a fair test, a testable question, naming a variable) get no tag unless they also carry an expectation's idea.
- For every tag, quote the words of the note that show the idea. If no words show it, don't tag it.
- Most notes show no expectation or one; two is unusual.
- Use the codes exactly as listed.`;

/** One expectation as a prompt line. */
function line(e: NgssExpectation): string {
  let s = `${e.code} | ${e.expectation}`;
  if (e.clarification) s += ` | Clarification: ${e.clarification}`;
  if (e.boundary) s += ` | Boundary: ${e.boundary}`;
  return s;
}

/**
 * The system text: instructions plus the whole K–8 list. Identical for every
 * scholar and every batch, so it caches across observer runs school-wide.
 */
export function ngssSystemText(list: readonly NgssExpectation[] = NGSS_K8): string {
  return `${INSTRUCTIONS}\n\n## NGSS performance expectations, K–8\n(code | expectation | clarification | assessment boundary)\n\n${list.map(line).join("\n")}`;
}

export function ngssUserMessage(notes: readonly NgssNote[]): string {
  const rows = notes.map(
    (n) =>
      `- [${n.id}] ${n.conceptLabel} (${n.domain}, Bloom ${n.masteryLevel.toFixed(1)}): ${n.evidenceSummary}`,
  );
  return `## Notes\n\n${rows.join("\n")}\n\nRecord the tags for every note above by calling ${NGSS_TAG_TOOL_NAME}. A note with no tag gets an empty list.`;
}

export const NGSS_TAG_TOOL = {
  name: NGSS_TAG_TOOL_NAME,
  description: "Record, for each note, the NGSS expectations it shows and the words that show each one.",
  strict: true,
  input_schema: {
    type: "object" as const,
    additionalProperties: false,
    required: ["notes"],
    properties: {
      notes: {
        type: "array" as const,
        description: "One entry per note in the request.",
        items: {
          type: "object" as const,
          additionalProperties: false,
          required: ["noteId", "tags"],
          properties: {
            noteId: { type: "string" as const, description: "The note id, exactly as given in brackets." },
            tags: {
              type: "array" as const,
              description: "Usually empty or one entry.",
              items: {
                type: "object" as const,
                additionalProperties: false,
                required: ["code", "evidence"],
                properties: {
                  code: { type: "string" as const, description: "An expectation code from the list." },
                  evidence: {
                    type: "string" as const,
                    description: "The words of the note that show this expectation's idea.",
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

/**
 * Read the tool call into note id → codes. Drops codes that aren't in the
 * list, tags with blank evidence, notes that weren't asked about, and
 * repeats.
 */
export function parseNgssTags(
  input: unknown,
  askedIds: ReadonlySet<string>,
  validCodes: ReadonlySet<string> = new Set(NGSS_K8.map((e) => e.code)),
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const notes = (input as { notes?: unknown } | null)?.notes;
  if (!Array.isArray(notes)) return out;
  for (const n of notes) {
    const noteId = (n as { noteId?: unknown })?.noteId;
    const tags = (n as { tags?: unknown })?.tags;
    if (typeof noteId !== "string" || !askedIds.has(noteId) || !Array.isArray(tags)) continue;
    const codes = out.get(noteId) ?? [];
    for (const t of tags) {
      const code = typeof t?.code === "string" ? t.code.trim() : "";
      const evidence = typeof t?.evidence === "string" ? t.evidence.trim() : "";
      if (!validCodes.has(code) || evidence.length === 0 || codes.includes(code)) continue;
      codes.push(code);
    }
    out.set(noteId, codes);
  }
  return out;
}
