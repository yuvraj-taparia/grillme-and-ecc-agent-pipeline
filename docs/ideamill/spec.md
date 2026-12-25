# ideamill: come back to something that works

## The problem

Someone types an idea and leaves. Today, trouble while they are away costs them the result:

- Reaching the spending limit stops everything, with no final check and no link.
- A Claude outage or usage limit stops the run after under a minute of retrying.
- The report can say "ready" although nobody checked the one thing they asked for.
- The report opens with details meant for a programmer.

The worst failure to guard against: **it says "Ready", but the main thing they asked for does not work.** Guard against it even where that is slower or costs more.

## Who it is for

A person with ideas who may not program. They are away during the run, then read one page and want to open the product. They may read it on a phone or with a screen reader.

## What they see and do

1. They run `ideamill make "..."` or `ideamill improve "..."` as today. No new command, option or setup.
2. The planner writes the **main job**: a short list of steps, each with a visible result.
3. The tickets that deliver the main job are built first. A fresh customer session then performs the steps in a real browser. If they pass, that version is saved as **the last version that works**.
4. Optional tickets follow, most valuable first, while money allows.
5. The end result is proved the same way. If the main job is broken it is repaired, at most twice in a row. If that fails, the person is given the last version that works.
6. If Claude is unavailable the run waits, up to 24 hours in total, and carries on alone. `status` shows why and when it tries again.
7. A notification appears on the computer when the run finishes, stops, or has questions.
8. The report opens with one plain page: verdict, how to open it, what it does, what is missing, cost, one next step.

## Words used in the code

- **Main job**: `run.mainJob`, an array of `{ id: 'M1', do, see }`.
- **Main ticket / optional ticket**: `ticket.main` is true or false.
- **Proof**: a passed performance of the whole main job on one exact version. The latest is `run.proof = { commit, tree, visits, steps, at }`. `tree` is the git tree hash of the product tested.
- **Last version that works**: the commit in `run.proof`.
- **Verdict**: exactly `Ready`, `Works, with parts missing` or `Not working yet`.
- **Dropped ticket**: status `aside`, plus `dropped: true` and a `reason`. It is not a new status, so dependents, reports and `--retry` keep working.

## Rules

### Main job and order
- The planner answers with `main_job` (1 to 7 items of `{do, see}`, neither blank) and `main` (boolean) on each ticket. The program numbers the steps `M1`, `M2` and so on.
- `checkPlan` refuses, in words the planner can act on: no main job or more than 7 steps; blank steps; no main ticket; a main ticket listed after an optional one; a main ticket waiting for an optional one; and, for a new product, a first ticket that is not main.
- The planner lists optional tickets in order of value. List order is build order.
- No optional ticket starts until every main ticket is finished or set aside.
- The step list is fixed once the plan is accepted. No later agent can change it.
- **Saved runs from before this change** have no `mainJob`. When one is loaded past planning, the program makes the first ticket main, the rest optional, and one step per criterion of that ticket (`do`: "Open the product and try this", `see`: the criterion, at most 7). This needs no agent.

### Proof
- Two new roles: `prover` (browser only, no code access, like `tester`) and `prover-cli` (for projects with no page, tools like `user`). Sonnet, cap $1. They perform only the main steps, in order, and answer `{ opened, steps: [{ id, passed, saw }], shows_in_a_test, verdict }`.
- Before the session the program installs the version and runs all its locked scripts itself. A failure there is a failed proof.
- It passes only if `opened` is true, every step id appears exactly once with `passed: true` and a non-blank `saw`, and the program counted at least one visit during that session. With no page there are no visits to count: every step must quote the command and what it printed in `saw`, and the report says visits could not be counted.
- **Failed** (a step failed, or the product did not build, start or open) leads to a repair. **Unclear** (no visits, missing or repeated steps, blank `saw`, no usable answer) gets one more fresh session, then counts as not proved. There is nothing known to repair, so no repair is made.
- A repair is a normal ticket with a `B` id, `main: true`, `severity: 'high'` and what failed. It goes through the same gates and reviews. At most two rounds in a row without a pass; the count is saved and returns to zero on a pass. If a repair ticket is set aside, stop repairing.
- Nothing is proved if no main ticket has landed.
- If the tree of the trunk equals `run.proof.tree`, the proof still holds and no session is spent.

### Order of the end of a run
- `build`: main tickets, prove, then optional tickets. If the proof does not pass, optional tickets are set aside with the reason "The main job does not work yet, so nothing was built on top of it."
- `check`: prove the trunk if needed; then the existing look by the customer and security reviewer, and its fixes; then the docs ticket `D1`, moved here from `ship`; then prove again if anything landed. Nothing may land after the last proof.
- `ship`: no agents. Automated checks, release, preview, report.
- If the main job was already unproved after repairs, skip the wider look and the docs.
- A customer that never opened the product no longer pauses the run. The look is tried once more, then recorded as not done.
- A run saved at `ship` whose trunk has no proof goes back to `check`.

### Verdict, decided only by the program
- **Ready**: the proof is for exactly the trunk's tree, every planned `T` ticket is done, the wider look was done with nothing serious open, and GitHub's checks did not fail or go unanswered (`none` is fine).
- **Works, with parts missing**: not Ready, but a proof exists. The person is given that proved version.
- **Not working yet**: no proof exists. No link, no preview and no open command is offered.
- The verdict is saved as `run.verdict`. Only Ready makes a release. A stopped run uses the same three verdicts, plus why it stopped.

### Giving out the last version that works
- Preview and `publish` use `run.proof.commit`. Runs with no proof keep today's behaviour in `publish`, including its warning, which now shows unless the verdict is Ready.
- When the trunk's tree differs from the proof's, the trunk is **not** rewritten, so nothing is lost and `resume --retry` can go on from it. Instead the program puts a plain copy of the proved version, with no git link, in `.ideamill/works/`, and the open command points there. For `improve` it also makes the branch `ideamill-<run>/works` at the proved commit, and the "take it" commands use that branch. When the trees match, neither exists.
- Tickets that landed after the proved version are listed as removed from what they were given.
- Never touch the owner's branch or uncommitted files.

### Money
- One named constant, `RESERVE_SHARE = 0.25`, in the budget module. The total limit never goes up.
- Three ceilings: **building** may use the limit minus the reserve; **finishing** (wider look, docs, repairs of the main job, high-severity fixes) may use the limit minus one prover cap; **proof** may use the whole limit. Medium fixes are building work.
- Each ticket records what it cost. A ticket's expected cost is the average of tickets landed in this run or, with none, the caps for one try: builder, two reviewers, and security if it is sensitive. The docs ticket is left out of that average, because it is far cheaper than a feature.
- An optional ticket starts only if its expected cost fits under the building ceiling after what running tickets are still expected to use. If it does not fit, wait for running tickets to finish and look again. If it still does not fit, drop it and every optional ticket after it.
- Running out of building money inside a ticket drops that ticket, not the run.
- Start a wider look only if the full caps of its two agents fit. Otherwise record it as not done and go on.
- Running out before the first ticket has landed still stops the run, with a report.

### Waiting for Claude
- **Temporary**: status 408, 429 or 500 and up, overload, network failure, and usage, session, weekly or rate limits. These wait.
- **Not temporary**: 400, 401, 402, 403, "not logged in", credit balance or billing, a spending limit on the Claude account, a missing `claude` command. Stop at once and say the fix, for example "Run `claude`, type `/login`, then: `ideamill resume \"<folder>\"`".
- **Unrecognised** failure with no usable output: the quick retries of today, then stop. A setup mistake must not wait for 24 hours.
- Quick retries stay. After them: save, then wait until one minute after the reset time if the message gives one that can be read with confidence; otherwise 1, 2, 4, 8, 16, then 30 minutes. A reset time is only a hint; the next real call decides. An unreadable or past time means growing gaps.
- If the reset is certain to fall after the allowance ends, do not wait for nothing: stop now, and report only the time that was really waited.
- One shared wait for all parallel agents. The 24 hours are clock time, never added up per agent. Calls about to start join the wait. No money is held while waiting, and no ticket loses an attempt.
- Saved in `run.wait`: time used, start, reason, next try. Restarting counts the wait up to the restart and tries at once. The allowance is refilled only when a run that used it all is resumed by the person.
- Compare against the clock in short steps, so a sleeping laptop does not stretch the wait.
- Time comes from an injected clock (`now`, `sleep`), so tests never really wait.
- `status` says "Waiting for Claude: <reason>. Next try at 15:01, in 40 minutes. Waited 2 hours of 24." `stop` works at once.
- When the allowance is used up: do every step that needs no agent (give out the last version that works, including a preview if chosen, and write the report), keep the stage, and give the resume command.

### Notification
- macOS: `osascript`, with the text passed as arguments, never put into the script. Linux: `notify-send`, with the text after `--`. Nothing else, and nothing over the network.
- At the end: product name and verdict. When it stops: name and a short reason. When questions are open and there is time to answer: the number of questions. Not when the person stopped it themselves.
- If it is missing, fails or takes over 5 seconds, ignore it silently.

## The report

One Markdown file, `.ideamill/report.md`. The program writes all of it from its own records. No agent writes or changes any of it, so a failed writer or an empty purse cannot stop it. The writer agent only writes the product's README.

```
# <name>: <verdict>

<one sentence in plain words; if it stopped early, why>

## How to open it
## What it does
## What is missing or was not checked
## What it cost
## Next step

---

# Details
```

- **How to open it**: the private link and who can open it, or the exact command and address. For Not working yet: "There is nothing to open yet," and which step failed and what was seen.
- **What it does**: the pitch and the main steps that passed.
- **Missing or not checked**: features not finished, dropped or removed, serious problems, a failed or unanswered automated check, a wider look that was not done. If nothing: "Nothing that I know of." Titles only, no logs.
- **Cost**: spent, limit, time waited for Claude if any.
- **Next step**: exactly one, with the exact command.
  - Stopped: `ideamill resume "<folder>"`, after the fix if there is one.
  - Dropped for money: `ideamill resume "<folder>" --retry --budget N`, where N is a whole number above the present limit that is enough to finish: each dropped ticket at the price of the dearest so far, or what it already used if that is more, then a new proof and a wider look.
  - Not working yet, or parts failed: `ideamill resume "<folder>" --retry`.
  - Ready: open it. With a preview, `ideamill publish "<folder>"`. For improve, the merge command.
- Everything in today's report stays under Details, including open problems, decisions and owner tasks, plus each main step with what was seen and the visit count.

## Look and feel

This is a command-line program, so there is no page to design. Keep its voice: short, plain sentences. No jargon on the first page: no "commit", "branch" or "ticket", except inside a command for `improve`. Use the terminal's own font and colours and add none. Never let a symbol or colour carry meaning alone: the verdict, a wait and a failure are written in words. Real Markdown headings in order, no tables or ASCII art on the first page, commands on their own line in a code block so a phone can wrap the rest and a screen reader can move between headings. Everything works from the keyboard.

## Limits and awkward input

- Names, titles and agent text on the first page are cut to one line of at most 200 characters, with Markdown headings and control characters neutralised, so nothing an agent wrote can look like a verdict.
- Folders with spaces and quotes give commands that still work when pasted.
- If the report or copy meets an error, still write the verdict and the reason.
- Finishing after a stop must not use the already-aborted signal, or its git commands will refuse to run.

## Out of scope

A dashboard, phone or email messages, a command for follow-up changes, new required setup, screenshots in the report, a container, and any change in `vendor/`.

## How it is built

- Plain JavaScript modules, Node 20 or newer, no npm dependencies, `node --test`. Keep the existing style: small modules, short comments that say why.
- New modules, each with a small interface: proving the main job; the verdict (pure: saved run and trunk tree in, one of three out); waiting for Claude; the notification. Extend the existing budget, plan, build, check, git, preview, report and conductor modules.
- Every rule is enforced by the program. Role files only explain the job.
- Tests use the stand-ins in `test/fakes` and a fake clock: no network, no money, no real waiting, no real notifications. Extend the stand-in team with the new planner fields and the prover roles, with scenes for a broken main job, an unclear one and a failed writer.
- **Old tests:** keep every test. Where this spec changes behaviour, update the assertion in place and say so. Expected: running out of money mid-build now finishes instead of pausing; a customer that never opens the product no longer pauses; "a run that is paused remembers why" needs another cause, such as a sign-in error; report headings use the new verdicts; failing GitHub checks and lasting serious bugs give "Works, with parts missing" and no release; usage limits wait.
- Existing commands and saved runs keep working.

## Decisions made while planning

- The report is written wholly by the program, which is stronger than letting a writer explain it.
- The earlier version is handed over beside the later work instead of undoing it, so nothing is lost and publishing still uses only the proved version.
- The main job is proved once early as well, because otherwise there is no earlier version to return to.
- The exact wording of Claude's limit messages could not be confirmed, so unknown wording is handled safely instead of guessed.
