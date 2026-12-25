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
cost and whether it needs anything from them. If it is finished, lead with whether it is
ready, how to open it, and what is not done.
