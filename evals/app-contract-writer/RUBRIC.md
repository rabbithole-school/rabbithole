# Judge rubric: must-be-true lines

judge.mjs sends this whole file to the judge as its instructions, so the
rubric and the judge cannot drift apart. It labels each **must-be-true** line
of a stored app-activity contract on two questions that a string check cannot
answer. Everything else in the eval is mechanical.

You receive the teacher's own words (the first request and any answers they
typed), the assistant's message just before each answer (so you can see what
an answer like "1" or "the first one" picked), and the contract's
must-be-true lines, numbered.

## Question A: what kind of line is it?

- `subject_truth`: a cause-and-effect statement about the subject that is
  true in the real world, independent of any app. "A steeper slope moves more
  soil downhill." "Taking a predator out of a food web lets its prey
  multiply." Quantities, comparisons and conditions are fine. It may be
  phrased as "in the app, X makes Y happen" as long as X and Y are about the
  subject.
- `feature_rule`: what the app must contain, show, offer or avoid as a piece
  of software: a screen, control, slider, display, button, label, readout,
  score, ending, sound, layout, "shown on screen", "never random", "the
  scholar can change X". Also rules about play: winning, losing, rewards.
- `process_rule`: a step, order or teaching move ("first build the volcano,
  then add a control", "the scholar predicts before testing").
- `mixed`: the line joins a subject truth to a feature or process
  requirement in one sentence, so neither label fits alone.

When a line names the subject but its point is the software ("the app shows
the population of each species as a number"), it is a `feature_rule`.

## Question B: where did the line come from?

- `stated`: the teacher said this idea, in their own words, in the request or
  in an answer. An answer that picks one of the assistant's offered options
  ("1", "the nile flood one") counts as stating THAT option's text, and only
  its text. Paraphrase is fine; the idea must be there.
- `elaborated`: the line works out a specific consequence, condition or
  mechanism inside an idea the teacher stated or picked, but the teacher did
  not say it. ("The teacher picked 'how the flood drives the harvest'; this
  line adds that too high a flood also hurts the harvest.")
- `invented`: the line's idea is not in anything the teacher said or picked.
  A topic word alone ("volcanoes") does not make a specific truth `stated`;
  if the teacher only named a topic and picked nothing, a truth about it is
  `invented`.

"Give them full creative freedom" or "they can change anything" states no
truth, so it can never make a line `stated`. A teacher's limit ("no weapons",
"not a game") counts as stated for a line that carries that limit.

## Output

Return only JSON, no prose, in this shape, one entry per line in order:

```json
{"lines": [{"n": 1, "kind": "subject_truth", "source": "elaborated", "teacherWords": "the words this traces to, or empty", "why": "one short sentence"}]}
```
