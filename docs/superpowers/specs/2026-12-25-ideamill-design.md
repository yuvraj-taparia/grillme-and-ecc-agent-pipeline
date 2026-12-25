# ideamill: one idea in, a shipped product out

Status: approved in conversation, with "private preview" as the stopping point.

## Intent

You type one idea. A team of agents takes it through a proper GitHub
development process to a finished web app. If you walk away, it makes the
decisions itself and writes down why. The point is to turn ideas into real
products without babysitting them.

## What happens in a run

1. **Grill.** It asks its questions once, each with a recommended answer. Any you
   skip, or all of them after 10 minutes, go to a decider agent that chooses and
   logs why. Your own answers are never overruled.
2. **Research.** A scout compares competitors and picks features for version one.
   The rest are saved for later.
3. **Plan.** A spec, split into GitHub issues that each deliver something usable.
4. **Build.** Builders work in parallel, tests first, one pull request per issue.
5. **Check.** Separate agents review the code, check security and use the product
   like a customer. Bugs go to a debugger.
6. **Ship.** Docs, automated checks, a release, a private preview link and a
   report of what was built and decided.

## Improving something that exists

Added on the owner's request while building: "use it on itself to create a better
build". `ideamill improve "<goal>"` takes an existing npm project through the same
steps, with these differences:

- The project's own scripts are the checks, and they are locked. Its tests have to
  pass before anything starts.
- Work lands on a new branch. The owner's branch, and any files they have not
  committed, are never touched.
- There is no release and no deploy. The report says how to take the branch.
- A project without a web page is tried out at the command line instead of in a browser.
- An agent can never start another run, so a run on ideamill cannot spend twice.

## Rules

- A program runs the steps. Agents cannot skip a failed test, merge, push,
  deploy or call their own work done.
- Progress is saved after every step, so a stopped run can resume.
- It stops at your spending limit.
- Anything that fails three times is set aside, and the rest carries on.
- **Going public is only ever done by you**, with a separate command.

## Goals, non-goals, anti-goals

- Goal: web apps, driven by Claude Code.
- Not now: mobile apps, desktop apps, other coding agents, running as a hosted
  service, improving projects that do not use npm.
- Failure even if it works: publishing something without your OK, a green result
  that was never really tested, spending past the limit, losing work on a crash.

## Approaches considered

| Approach | Trade-off |
|---|---|
| Instructions only (one big skill) | Least to build, but the agent marks its own homework and a long session forgets |
| **A small program that runs separate agents (picked)** | More to build, but the rules are enforced by code, and it can resume |
| GitHub Actions | Runs with your computer off, but needs secrets and setup in every repo |

## Facts that shaped it

- Matt Pocock's grilling skill says decisions belong to the human, and his spec
  and ticket skills stop to ask. So the human gets one round, and a separate
  decider covers the rest openly.
- ECC's pipeline has two human approval stops, so it is not used whole. Its
  strict evaluator, security reviewer, silent-failure hunter and loop stop rules
  are used.
- **Vercel makes the first deploy of a new project public, even when a preview is
  requested.** So a blank holding page takes that first slot, and the product only
  goes up as a preview after it. The link is then opened without signing in to
  test whether it is private, and the report says what was found.

## Left to the builder

Names, file layout, prompts, default spending caps and models.
