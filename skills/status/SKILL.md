---
name: status
description: Show how an ideamill run is going.
argument-hint: folder (optional)
disable-model-invocation: true
---

Run `node "${CLAUDE_PLUGIN_ROOT}/bin/ideamill.js" status "<folder>"`. The folder is
"$ARGUMENTS" if that is not empty, then the one from earlier in this conversation, then
the current one.

Tell the user in a few plain sentences what is finished, what is under way, what it has
cost and whether it needs anything from them. If it says it is waiting for Claude, say why
and when it tries again: it carries on by itself, for up to 24 hours in total.

If it is finished, lead with the first page of the report: its verdict in the same words
(`Ready`, `Works, with parts missing` or `Not working yet`), how to open it, what is
missing or was not checked, and the one next step with its command. Never claim more than
the verdict does. For a run that stopped early, the same page is in
`<folder>/.ideamill/report.md`.
