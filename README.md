# ideamill

Type one idea. A team of agents asks you a few questions, looks at the competition, plans
it, builds it, tries it out like a customer, fixes what is broken, and gives you a private
link to the result. If you walk away, it makes the decisions and writes down why.

```bash
ideamill make "a page that splits a restaurant bill between friends"
```

## What happens

| Step | Who | What you get |
|---|---|---|
| Grill | Interviewer, decider | One round of questions. Skip any, or all, and it decides |
| Research | Scout | What competitors do well and badly, and what version one needs |
| Plan | Planner | A spec, split into GitHub issues |
| Build | Builders, reviewers, debugger | One pull request per issue, tests first, several at once |
| Check | Customer, security reviewer | The finished product used in a real browser. Bugs go back to be fixed |
| Ship | Writer | README, automated checks, a release, a private preview and a report |

Agents do the work, but a program runs them, and it does not take their word for anything:

- It runs the types, lint, tests and build itself before anything goes in.
- It takes each change back out and re-runs the new tests. If they still pass, they prove
  nothing, and the work goes back.
- Skipped or deleted tests, weakened scripts and committed secrets are refused.
- It counts visits to the product, so a tester cannot claim to have tried it.
- After three failures it sets a ticket aside, carries on, and says so in the report.
- It stops at your spending limit, and saves after every step so it can carry on later.

**It never makes anything public.** That takes `ideamill publish`, run by you, with a
typed confirmation.

## Setting up

You need macOS or Linux (or WSL on Windows), Node.js 20 or newer, git, Chrome, and
[Claude Code](https://claude.com/claude-code), signed in.

```bash
git clone <this repository> && cd ideamill && npm link
ideamill doctor
```

`doctor` lists what is missing. Two things are optional:

- **GitHub:** `gh auth login`. Without it, everything stays on your computer.
- **A private link:** `npm i -g vercel && vercel login`. Without it, you open the product
  on your own computer.

### Inside Claude Code

```
/plugin marketplace add <path to this folder>
/plugin install ideamill@ideamill
/ideamill:make a page that splits a restaurant bill between friends
```

## Using it

```bash
ideamill make "your idea"              # asks its questions here, then gets on with it
ideamill make "your idea" --detach     # runs in the background
ideamill status my-idea                # how it is going, and any questions for you
ideamill answer my-idea Q1="yes" Q2="only for teams"
ideamill resume my-idea --budget 50    # carry on after a stop
ideamill publish my-idea               # make it public
```

Handy options: `--budget 30` (dollars), `--alone` (ask nothing), `--local` (no GitHub),
`--model opus` (one model for everyone). `ideamill` on its own lists them all.

### Improving something you already have

```bash
cd my-project && ideamill improve "make it faster on phones"
```

It works on a new branch and leaves yours alone, including files you have not committed.
The project needs npm and a `test` script that passes. Leave the goal out and it finds its
own.

## Good to know

- **Cost.** The default limit is $30. With a Claude subscription it counts toward your
  usage instead of being billed.
- **What agents can touch.** Each one gets only the tools its job needs and cannot write
  files outside its own folder, or push, merge or deploy. GitHub and Vercel tokens are
  hidden from it. Builders do run code they wrote, as you, on your computer, so this is a
  strong fence but not a sealed box. For that, run it in a container or a spare account.
- **The preview link.** Vercel makes the first deploy of any new project public. So a blank
  page goes first, and your product only goes up as a preview after it. ideamill then opens
  the link as a stranger would, and the report says whether it is really private.
- **What it makes.** Web apps in TypeScript, with Vite, or Next.js if it needs a server.

## How it is put together

- `src/conductor.js` runs the steps. `src/build.js` handles tickets. `src/gates.js` holds
  the checks nobody can talk their way past.
- `roles/` describes each member of the team: what it does, what it may use, and its share
  of the budget.
- `vendor/` holds the parts of [mattpocock/skills](https://github.com/mattpocock/skills)
  and [ECC](https://github.com/affaan-m/ecc) the team works from, unmodified, with their
  licences.

Run the tests with `npm test`. They use stand-ins for Claude, GitHub and Vercel, so they
cost nothing and need no network.
