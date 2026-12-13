# Standards-tagging eval (science)

Scores how well the standards tagger links a scholar's science mastery notes to
NGSS performance expectations, against labels checked by hand. Science has no
other measure (math comes from the practice engine, reading and writing from the
competency scorer), so these tags are the record of a child's science: they light
the child's Sky, colour the mastery markers in a scholar's feed, and are what a
science view would count. A wrong tag shows a teacher an idea the child never
touched, often marked as met.

The tagger tags science only. The math and ELA pass it used to run was scored
the same way in December 2026 (45% of math tags and 16% of ELA tags right) and
removed.

It also runs a reader for NGSS's crosscutting concepts, to compare the two ways
of describing a child's science.

## Run

```bash
# 1. Pull notes from prod as the read-only account (data/ is gitignored)
set -a; source ~/.claude/rabbithole-prod.env; set +a
node evals/standards-tagging/fetch-notes.mjs <scholarId> [<scholarId> …]

# 2. Label data/notes.json into data/labels.json (see Labels below)

# 3. Score
set -a; source ~/code/.env.local; set +a
npx tsx evals/standards-tagging/run.ts live                 # tags in prod today
npx tsx evals/standards-tagging/run.ts new                  # the shipped NGSS pass
npx tsx evals/standards-tagging/run.ts new --model claude-haiku-4-5-20251001 --effort none
npx tsx evals/standards-tagging/run.ts ccc                  # crosscutting concepts + band
npx tsx evals/standards-tagging/run.ts agree                # labels-A vs labels-B
npx tsx evals/standards-tagging/run.ts score <out-name>      # re-score a saved run
npx tsx evals/standards-tagging/run.ts audit <out-name> … --set all  # saved runs against data/audit.json
```

Add `--set holdout` to any of these to use the `holdout-*` files (notes the
prompt was never tuned on), or `--set all` to tag every candidate note without
scoring.

`new` imports `convex/lib/ngssTagging.ts`, so it scores exactly the prompt,
tool and parsing the mapper runs. Reports land in `out/` (gitignored).

## Labels

`data/labels.json` maps each note's short id (`n001`…) to:

```json
{ "pe": ["3-LS4-3"], "near": ["3-LS4-2"], "ccc": [{ "c": "Cause and effect", "band": "3-5" }], "why": "…" }
```

- `pe`: the expectations whose idea the note shows (a misconception about the
  idea counts).
- `near`: same topic, but not that idea. A tag here scores as a near miss.
- `ccc`: crosscutting concepts the child visibly reasons with, and the band
  that reasoning matches.

The December 2026 labels came from two independent model readers (Opus 5.5)
with disagreements adjudicated. Model-written labels can share a model's blind
spots, so a teacher spot-check of a sample is the next step before treating the
numbers as settled.

## Scores

- **Precision**: share of tags that are right. Near misses and wrong tags both
  count against it.
- **Recall**: share of labelled expectations the tagger found.
- **Wrong tags counted as met**: wrong tags a teacher would see marked met
  (`fourStop` at or above the expectation's expected depth). These mislead most.

## Results, December 2026

Opus 5.5 at low effort, on notes from the 13 enrolled scholars:

| | Tags right | Notes found | Wrong (not near) |
|---|---|---|---|
| Tags in prod before the change, 100 labeled notes | 19% | 32% | 47 of 79 |
| New tagger, same 100 (the prompt was tuned on these) | 76–80% | 82–84% | 0 |
| Tags in prod before the change, 60 held-out notes | 20% | 29% | 28 of 51 |
| New tagger, same 60 held-out notes | 79% | 71% | 1 of 34 |

Sonnet 5.5 with the same prompt: 81% right but 59% of notes found. Haiku: 35%
right. Nearly every tag that isn't right is a sibling expectation in the same
topic (the same idea at grade 5 and in middle school).

## Tightening, December 10 2026

The labeled sets above were lost with the worktree that held them, so this
round was scored against an audit instead. Every NGSS tag in prod for the 13
enrolled scholars (778 tags) was judged against the tagger's own rules and the
clarification statements: 642 fit, 116 were borderline and 20 were wrong. Two
model readers (Opus 5.5) judged twelve scholars and the thirteenth was judged by
hand. `data/audit.json` holds the verdicts by note id and code.

The wrong tags followed a few patterns, and the prompt now names each one:
games, drawings and apps tagged for what the child typed or how it looks; a
food chain put in order tagged as energy or matter moving; an idea the child
only agreed to; relatedness argued from DNA (no K–8 expectation) and binary
letter codes; and notes about the child's dreams or feelings. Each run below tags
all 1,185 candidate notes with `--set all`.

| Run | Good kept (of 642) | Borderline kept (of 116) | Wrong kept (of 20) | Good share | Good-tag notes left untagged (of 547) |
|---|---|---|---|---|---|
| Previous prompt, rerun | 501 | 49 | 8 | 90% | 32 |
| New prompt, run 1 | 477 | 27 | 2 | 94% | 56 |
| New prompt, run 2 | 493 | 32 | 4 | 93% | 44 |

"Good kept" counts the same code on the same note. A rerun of the same prompt
moves about a hundred good tags to a neighbouring code (MS-LS2-4 to MS-LS2-2,
5-LS2-1 to MS-LS2-3), so the last column is the one that shows hidden work. The
new prompt drops about half the borderline tags and most of the wrong ones, and
leaves 12 to 24 more notes untagged than the old one. Most of those are short
recall notes (sorting adaptations into physical and behavioural, matching
animals to habitats) and a few wrong ideas. Two earlier drafts that also
required the child to state a relationship left 59 to 113 notes untagged and
were dropped.

## Privacy

`data/` and `out/` hold children's learning notes. They stay on staff machines:
never commit them, paste them into a PR, or send them to a model outside the school's Anthropic account (no Copilot CLI delegates).
