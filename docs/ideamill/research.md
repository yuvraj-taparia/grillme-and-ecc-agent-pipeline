# Research

The complaints I found fit the decisions already made: tools say "done" when the thing doesn't work, paid usage runs out with nothing usable, and long runs stall at usage limits. Nothing I saw argues against those decisions.

Version one should be chosen over other tools because "Ready" is proved by the program performing the person's main job in a real browser, and a run that hits trouble still ends with something openable or a plain statement that it isn't working.

Evidence is limited. Only one product page opened (Claude Code /goal); the rest comes from search-result summaries. I also had no file-reading tool, so I relied on the README in the brief and did not inspect the code. The planner should check the current code before sizing the work.

## What is out there

- [Claude Code /goal](https://code.claude.com/docs/en/goal)
  - Does well: Keeps working toward a stated condition, with a separate model judging after each turn. Retries some temporary errors and can wait for a usage limit to reset in an interactive session. (Page opened.)
  - Weak spot: Its own docs say the evaluator runs no commands and reads no files; it judges only what the conversation shows. Automatic retries stop after three, and rate or usage limits pause the goal.
- [Replit Agent](https://replit.discourse.group/t/why-does-the-replit-agent-not-work-and-still-get-billed-even-when-the-agent-confirmed-it-had-completed-the-task-correctly/7453)
  - Does well: Builds apps from plain language and, per search results, tests them with browser automation.
  - Weak spot: Forum users report fixes claimed as complete that changed nothing, and large spend with unfinished work. Seen in search results only; the page did not open.
- [Bolt.new](https://www.trustpilot.com/review/bolt.new)
  - Does well: Reviewers praise how fast it makes a prototype.
  - Weak spot: Reviews report tokens spent on repeated fix loops without reaching a working app. Seen in search results only.
- [Lovable](https://lovable.dev/faq/ai-agent/credits/credits-used-nothing-changed)
  - Does well: Aimed at people building apps by chatting, with a cheaper planning mode.
  - Weak spot: Search results show a help page about credits used with nothing changed, and third-party reports of false "fixed" claims. The page did not open.
- [Cursor cloud agents](https://cursor.com/blog/self-driving-codebases)
  - Does well: Per search results, agents run on their own machines, test in a browser, record proof and produce pull requests.
  - Weak spot: Built around pull requests for developers, so a non-programmer would have to judge the result themselves (my inference). Page not opened; I found no specific complaints.
- [Ralph for Claude Code](https://cdn.jsdelivr.net/gh/frankbria/ralph-claude-code@main/README.md)
  - Does well: An open-source loop that keeps Claude Code working unattended.
  - Weak spot: A developer tool to set up and supervise. The README did not open, so its limit handling and completion checks are unverified.

## In version one

- **Main job first: before building, the planner records the main job as a few steps with visible results. The first ticket or tickets deliver it end to end, and the rest are marked optional and ordered by value.**: It gives the final check something fixed to test, and means stopping early still leaves a usable product.
- **Proved verdict: a fresh customer session performs those steps in a real browser on the final merged version. The program picks "Ready", "Works, with parts missing" or "Not working yet"; missing or unclear results count as not passed.**: Answers the most common complaint found, "it said done but it doesn't work", which is also the worst failure named in the decisions.
- **Repair or step back: up to two repair rounds if the main job fails, then return to the last saved version where it passed and list what was removed. With no such version, say "Not working yet" and offer no broken link.**: The person should come back to something that opens, or be told plainly that nothing does.
- **Money held back: reserve 25% of the limit (one named setting) for the final check, essential fixes and the report. Start no optional ticket that would cut into it, and list what was dropped.**: Answers complaints about money spent with nothing usable, without raising the limit.
- **Wait out temporary trouble: save, then wait for the reset time or retry with growing gaps of up to 30 minutes, at most 24 hours per run across restarts. Status shows it and stop works; sign-in, billing and setup errors stop at once with the fix. When the wait runs out, finish using only steps that need no agent.**: Stalling at usage limits is a repeated request from unattended users, and the person is away.
- **Plain first page and local notification: the report opens with verdict, how to open, what it does, what is missing or unchecked, cost, and one exact next command. The program can produce it without the writer. A notification on this computer only fires on finish, stop or need for input.**: A non-programmer can understand the outcome on return, even if the run failed late.

## Saved for later

- **Visual dashboard of run progress**: Left out of this round by decision.
- **Phone or email messages**: Left out by decision; notifications stay on this computer.
- **A command for follow-up changes**: Left out by decision; the existing improve command remains.
- **Screenshots or a recording of the main job in the report**: Would help the person trust the verdict, but the program's recorded step results are enough for version one.
- **Sealed container for running builders**: The README already states this limit; it would add required setup.

## Could not be confirmed

- The ideamill code itself: I had no file-reading tool, so I don't know what of the above already exists beyond what the README says.
- Pages for Replit, Lovable, Bolt.new, Cursor, Ralph for Claude Code and Trustpilot did not open (proxy refusals or 403), so those entries rest on search-result summaries and their complaints are unverified.
- How often the reported failures happen; the complaints are self-selected forum posts and reviews.
- What errors and reset times the Claude CLI returns in non-interactive mode for usage limits and outages. The builder needs to check this before relying on a reset time.
- Whether desktop notifications work on every supported system, including WSL.
