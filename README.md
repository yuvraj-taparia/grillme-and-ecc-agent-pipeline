# ideamill

Type one idea. A team of agents asks you a few questions, looks at the competition, plans
it, builds it, tries it out like a customer, fixes what is broken, and gives you a private
link to the result. If you walk away, it makes the decisions and writes down why.

```bash
ideamill make "a page that splits a restaurant bill between friends"
```

## What happens

For a picture of the whole team at work, download `docs/ideamill-map.html` and open it in a browser.
[`docs/ideamill-graph.html`](docs/ideamill-graph.html) is one graph of all 30 agents and every arrow between them.

| Step | Who | What you get |
|---|---|---|
| Grill | Interviewer, decider | One round of questions. Skip any, or all, and it decides |
| Research | Scout | What competitors do well and badly, and what version one needs |
| Business and functional plan | Strategist | Who it is for, why they would pick it, what it does, and the main job in steps |
| Architecture and design | Systems architect, data architect, UX designer, UI designer | The parts, what is stored, every screen with its words, and the look |
| Technical plan and tickets | Tech lead, planner | Libraries, modules and risks, then the work split into GitHub issues |
| Challenge the plans | Product critic, technical critic | People who wrote none of it read all of it. Real mistakes go back to their author, once |
| Design and develop, in a loop | Back-end and front-end designers and developers, full-stack builder, debugger | For each issue: a design, then tests and code by whoever it needs. If a check or review fails, that design is thrown away and it is designed again, then developed again. If two pieces of work collide, the design stays and the two are joined |
| Checks and reviews | The program, failure analyst, test engineer, two reviewers, interface, data and security specialists | The program runs the checks and cannot be talked round. The analyst says why something failed. The test engineer says whether passing means anything |
| Prove and finish | Prover, customer, security reviewer, writer, README tester | The main job performed in a real browser, bugs sent back to be fixed. Once the product is final: the README, someone who tries every command in it, then the main job performed again |
| Ship | No agents | Automated checks, a release if it is Ready, a private preview and a report |

The report gives one of three verdicts, decided by the program:

- **Ready:** the main job was performed on exactly this version, everything planned was built,
  nothing serious is open, and the automated checks did not fail. Only this makes a release.
- **Works, with parts missing:** the main job was performed, but something else fell short.
- **Not working yet:** there is no proof that the latest version does the main job. No link is
  offered.

Agents do the work, but a program runs them, and it does not take their word for anything:

- It runs the types, lint, tests and build itself before anything goes in.
- For every feature and bug fix, it takes the change back out and re-runs the new tests. If
  they still pass, they prove nothing, and the work goes back.
- Skipped, removed or deleted tests, changed scripts and committed secrets are refused.
  Reviewers are told about any old test or check setting that was touched.
- It counts visits to the product, so a tester cannot claim to have tried it.
- One issue is designed and developed at most three times, and collisions with other work are
  sorted out at most three times. After that it sets the issue aside, carries on, and says so.
- It stays within your spending limit. A quarter is kept back for finishing and checking, so when
  money runs short it leaves out the least valuable features and lists them. It saves after every
  step, so it can carry on later.
- If Claude is down or you reach a usage limit, it waits and carries on by itself, for at most
  24 hours in total. A sign-in or billing problem stops it at once and says what to do.
- A notification appears on your computer when it finishes, stops on a problem or has questions
  for you (`osascript` on macOS, `notify-send` on Linux). Nothing is sent anywhere else.

**It never makes your product public.** That takes `ideamill publish`, run by you, with a
typed confirmation.

## Setting up

You need macOS or Linux (or WSL on Windows), Node.js 20 or newer, git, Chrome, and
[Claude Code](https://claude.com/claude-code), signed in.

```bash
git clone https://github.com/yuvraj-taparia/Ideamill && cd Ideamill && npm link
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
ideamill stop my-idea                  # stop a run in the background
ideamill resume my-idea --budget 50    # carry on after a stop
ideamill publish my-idea               # make it public
```

Handy options: `--budget 30` (dollars), `--alone` (ask nothing), `--local` (nothing leaves your
computer), `--model opus` (one model for everyone). `ideamill` on its own lists them all.

### Improving something you already have

This is also how you ask for a change to a product ideamill made: run it in that folder.

```bash
cd my-project && ideamill improve "make it faster on phones"
```

It works on a new branch and leaves yours alone, including files you have not committed.
The project needs npm, a `test` script that passes, and to be the top folder of its git
repository. Leave the goal out and it finds its own.

## Good to know

- **Cost.** The default limit is about $30; the last session can run slightly over. With a
  Claude subscription it counts toward your usage instead of being billed. In real runs, a
  countdown page went from one sentence to Ready for $6.22, a bill-splitting page needed more
  than the $12 it was given, and seven upgrades to ideamill itself took $14.58.
  Those were before every part got its own design. The full team of 30 built 5 of the 8 planned
  parts of a packing-list app for $17.38: about $3 for the plans and the critics, $2 for each
  part, and $3 to try it out and fix what that turned up. It suggested $39 to finish the rest.
- **What agents can touch.** Each one gets only the tools its job needs, and is refused
  when it tries to write files outside its own folder, push, merge or deploy. Tokens in your
  environment are hidden, and tools are pointed away from saved GitHub and Vercel sign-ins.
  But builders run code they wrote, as you, on your computer, and code that went looking
  could still find those files. This is a fence, not a sealed box. For a sealed box, run it
  in a container.
- **Where it works.** Agents work in `~/ideamill-work`, on copies of the project. It is only
  needed while a run is going or can still be resumed.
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

### Training the team

Each file in `roles/` is the handbook of one agent. `training/exams.js` holds exams with planted
mistakes, and a program marks the answers:

```bash
npm run train                              # the whole team, about $1 of Claude usage
npm run train data-architect               # one agent
npm run train -- --without-handbook        # the same Claude with only a job title, to compare
```

When you change a handbook, run its exam. When an agent gets something wrong in a real run, add
an exam for it first.

Run the tests with `npm test`. They use stand-ins for Claude, GitHub and Vercel, so they
cost nothing and need no network.
