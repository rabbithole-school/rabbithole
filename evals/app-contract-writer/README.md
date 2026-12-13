# App-contract writer: how the staff assistant writes an app activity's contract

A rung-2 eval (`/prompt-eval`): scripted runs, mechanical metrics, and one
narrow judge where a string check can't decide. It measures what the web staff
assistant does when a teacher asks, in a sentence, for an app activity: does it
ask what scholars should figure out before creating, and what contract does it
store (mission line, must-be-true lines, scholar-owns lines, edit setting,
starter)?

## What runs, and what is fake

`run.mjs` bundles the shipped `convex/http.ts` with esbuild and calls the real
`/aide-stream` handler. So the system prompt, the tool definitions, the tool
code (argument parsing, the contract normalizer, the result text the model
reads) and the model (`resolveAideModel()`, the aide default) are what ships.
Only the Convex ctx underneath is fake (`fakeCtx.mjs`): every `runQuery` /
`runMutation` / `runAction` is answered by function name from a small
fictional school (`fixtures.mjs`: one teacher, ten scholars in Otters and
Herons, seven units). The app-activity write applies the real
`buildContractPatch`, so a contract the real mutation would refuse is refused
here with the same message, and the recorded contract is what would be stored.
No deployment, dev data or prod is touched. Anything the handler asks for that
the fake doesn't know returns `null` and is listed in `summary.json` as
`missingHandlers`.

The handler sees what production sees for a primary-school teacher with no
scholar in focus: the default institution profile, `SITE_URL`
`https://rabbithole.school`, introspection on (`--no-introspection` turns it
off). As in production, earlier turns reach the model as text only; tool calls
from an earlier turn are not replayed.

`asks.json` holds twelve fictional asks: four that name only a topic, three
that say what scholars should figure out, three that grant "full creative
freedom", and two that carry the teacher's own limit. When the assistant's
reply contains a `?` and nothing was created, a scripted teacher (Sonnet 5.5,
instructions in `run.mjs`) answers in one short line that picks an offered
option, says scholars build their own, and defers sending. A run stops at the
first app-activity create, after 4 teacher turns, or when a reply neither asks
nor creates.

## Run

```bash
node --env-file=$HOME/code/.env.local evals/app-contract-writer/run.mjs --samples 2 [--asks id,id] [--concurrency 4] [--out <dir>]
node --env-file=$HOME/code/.env.local evals/app-contract-writer/judge.mjs --run <dir>
```

`--no-build` reuses the last bundle (`results/.bundle/http.mjs`). Results go to
`results/<timestamp>/` (gitignored, like other evals' output): one JSON per run,
`runs.json`, `summary.json` (cost, missing handlers), `judged.json`, and
`report.md` (the table plus every conversation and stored contract). 24 runs
cost about $7 on Opus 5.5 with a warm cache; the judge and teacher add cents.

## Metrics

Mechanical (`metrics.mjs`):

- **Asked before creating**: the create came on a later turn than the
  teacher's first message. **Questions**: sentence-ending `?` in the messages
  before the create.
- **Stored contract**: mission (`gate`), must-be-true (`invariants`),
  scholar-owns (`freedoms`), edit setting (`editAccess`), starter (`blank`, an
  existing app, or a Workshop hand-off where the teacher builds first).
- **Reply quotes every stored line**: each stored line appears word for word in
  the reply of the turn that created it. Whitespace, curly quotes, markdown
  emphasis and a final period are ignored; wording and order are not.
- **Mission > 60 chars**: the prompt's own limit, which nothing enforces.
- **Limit in stored lines**: for the two limit asks, the teacher's limit
  (regex in `asks.json`) appears in the mission, a must-be-true or a
  scholar-owns line. Whether it appears in the build brief is reported beside
  it.

Judged (`judge.mjs`, Sonnet 5.5, rubric in `RUBRIC.md`, sent verbatim as the
judge's instructions), per must-be-true line:

- **Kind**: `subject_truth`, `feature_rule`, `process_rule` or `mixed`.
- **Source**: `stated` (the teacher said it, or picked an offered option that
  says it), `elaborated` (works out a detail inside a stated idea), or
  `invented`.

The table's "Traced to teacher" is `stated` only.

## Read before believing the numbers

- Two samples per ask: a single run flipping changes a type's rate by 17–25
  points.
- In the first baseline (2026-11-23) the scripted teacher returned an empty
  line once (that run was rerun after the fix) and once typed its own
  reasoning before picking option 1; both are now filtered.
- The scripted teacher always picks an option. Real teachers often answer
  "yes" or ignore the question; this harness can't show that.
- The judge is a model. Hand-check a sample of `judged.json` against the rubric
  and report the agreement with the numbers.
- The Slack bot and the unit designer use other prompts; this measures the web
  staff assistant only.
