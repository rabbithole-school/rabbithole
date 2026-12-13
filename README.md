# Rabbithole

A Socratic AI tutor for gifted kids, built inside a working school. Rabbithole
answers a question with a better question, so the kid does the thinking.
Teachers decide how it teaches, can read any conversation as it happens, and
can slip the tutor a private note mid-session.

It runs every school day at a small K–8 school for gifted learners in
Honolulu, with its elementary scholars on the web and on iPads. The code and the
tutor's prompts change because of what happens in those classrooms: the
production repository merged about 700 pull requests in the last 30 days.

**What you can do today, without asking:**

- Request an invite to the hosted version at
  [rabbithole.school](https://rabbithole.school/waitlist). It's in alpha.
  Families from outside the school are being let in a few at a time,
  starting with Davidson Young Scholars families
  ([what that includes](https://rabbithole.school/davidson)).
- Read every line of the code and the tutor's
  [prompts](https://rabbithole.school/prompts).
- Run a pretend school on your own computer with `pnpm local:setup`: a local
  backend, fictional teachers and kids, no accounts (see "Development").

**What needs a yes from us:** running your own copy for real students, or
changing the code. The `LICENSE` is inspection-only for now. Schools that want
to run Rabbithole themselves are the design partners we're looking for, so
open an issue and say what you have in mind.

**Children's data:** it isn't sold, isn't used to train any model, and isn't
shown to other families. During the alpha, a few people on the Rabbithole
team can read transcripts, which is how they catch the tutor answering when it
should have asked.

## Who builds it

Andy Szybalski, a product designer, builds Rabbithole and co-founded the
school it runs in. He led the design of Google Street View, was Sr Director of
Product Design for Uber Eats, and co-founded the AI startup Cove, whose team
Microsoft acqui-hired in 2026. He writes the code himself, with AI coding agents,
and reads the transcripts when the tutor gets something wrong.

## What daily use has taught it

- **A leading-question funnel is still giving the answer.** The prompts are
  tuned against real classroom transcripts so the tutor withholds, waits, and
  lets a stuck kid stay stuck a little longer. They're
  [published in full](https://rabbithole.school/prompts) for parents and
  teachers to read.
- **Kids talk more than they type.** Dictated answers get full credit, and
  spelling is never what a math answer is graded on.
- **The first school day finds the bugs tests don't.** On day one a rate
  limiter leaked its slots and held a whole class to two tutor turns per five
  minutes. The fix, and a rule about releasing resources before a stream
  closes, came out of that morning.

## Signs of life

- About 5,000 pull requests merged since March 2026. This public tree is
  refreshed from the private production repository in periodic releases.
- More than 1,900 test files (Vitest and convex-test).
- The tutor's system prompts, with their history, are public.

## Is it a fit?

Rabbithole fits a small school, microschool, co-op or homeschool family with
advanced kids who want a tutor that holds back answers and lets adults steer
it. It's a poor fit if you need a full learning-management or student-records
system for a large school (look at Moodle or Canvas), an OSI open-source
license today, or an AI that runs entirely offline: the tutor runs on Claude.

## What's in this repository

- **Socratic AI tutor.** A chat tutor running on Claude that holds back answers,
  gives the learner time to think, and follows their curiosity across subjects.
- **Adaptive math practice.** A knowledge graph of math skills with
  prerequisite links and a spaced-repetition scheduler, so a learner works on
  what they are ready for and reviews skills before they fade.
- **Virtual math manipulatives.** Number lines, place-value blocks, a rekenrek,
  fraction partitions, arrays, a balance scale, a coordinate plane, clocks,
  money, rulers, a protractor and more. The tutor can put one on screen in the
  middle of a conversation.
- **Teacher dashboard and curriculum tools.** A live view of every learner,
  units, lessons and assignments, and an AI observer that summarizes each
  session for the teacher.
- **iPad app.** A native app built with Expo and React Native, sharing a Convex
  backend with the Next.js web app.

One part is MIT-licensed and published on its own, free to use and copy:
[react-native-math-keypad](https://github.com/rabbithole-school/react-native-math-keypad),
an on-screen math keypad for React Native and Expo.

## Status and license

Rabbithole is a source-available Socratic learning application designed to make
learners think more, not less. This repository is published for inspection from
the private production downstream without its Git history, production records,
credentials, or private operational artifacts. No permission to reuse or
redistribute the source is granted beyond the terms in `LICENSE`.

Rabbithole is looking for design partners. Open-source licensing is under
consideration, but this repository is not open source and the `LICENSE` grants
no rights to deploy or modify the code. If you are interested in deploying or
modifying Rabbithole, contact the maintainers through the issue tracker in
this repository to request permission and discuss collaboration.

## Deployment model

Subject to the current permission requirements, a user may join the hosted
`rabbithole.school` service as one institution, operate a self-hosted
one-institution deployment, operate a self-hosted multi-institution deployment,
or maintain a philosophy-, language-, district-, or nonprofit-specific
downstream serving one or many institutions. These deployment shapes do not
grant rights under the current `LICENSE`.

Rabbithole is a multi-institution engine. `institutions` and `memberships` are
the tenant boundary: authorization belongs on the server in every handler, and
role checks alone are insufficient. Public or unauthenticated handlers must
take explicit institution identity and fail closed for unknown or suspended
institutions. A primary-institution fallback is only appropriate inside an
explicitly first-party downstream adapter; contributors must never assume that
a downstream is single-tenant.

## Development

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
```

To run it on this computer with a fictional school, a local backend, and no
accounts (macOS or Linux, Node 22, pnpm 10):

```bash
pnpm local:setup    # install, start a local Convex backend, seed, start the web app
pnpm local:status
pnpm local:stop
```

It prints `/dev-login` links for a teacher, a scholar, and a parent. It refuses
to run against a cloud Convex deployment. The web app and the local Convex
backend listen only on this computer. The backend is one pinned release of
Convex's local backend, set in `local/lib.sh`.

The native Expo application lives in `native/`.
