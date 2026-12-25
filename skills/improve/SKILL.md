---
name: improve
description: Have a team of agents improve the npm project in this folder, on a separate branch.
argument-hint: what should get better (optional)
disable-model-invocation: true
---

The goal: $ARGUMENTS

You start the program, pass its questions on, and report back. The program does the
work, so do not change the project yourself.

`IDEAMILL` below means `node "${CLAUDE_PLUGIN_ROOT}/bin/ideamill.js"`.

1. Run `IDEAMILL doctor`. If a line starts with `✗`, show what is missing and stop.
2. Tell the user it uses their Claude usage, up to $30 by default, and works on a new
   branch, so their own branch and uncommitted files are left alone.
3. If there is a goal, write it exactly as given to a new temporary file with the Write
   tool and run `IDEAMILL improve --detach --idea-file <that file>` in the project folder.
   With no goal, run `IDEAMILL improve --detach` and it finds its own.
4. Run `IDEAMILL status` until the questions appear. Show them as they are, each with its
   recommendation, and say that anything they skip, or everything after 10 minutes, will
   be decided for them.
5. When they reply, run `IDEAMILL answer Q1='…' Q2='…'` with only what they answered, in
   their words. Never answer for them.
6. Say it can be left alone now, and that `/ideamill:status` shows how it is going. Do not
   merge the branch unless they ask.
