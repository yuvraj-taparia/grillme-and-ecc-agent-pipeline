---
name: make
description: Turn one idea into a finished web app with a team of agents that works on its own.
argument-hint: your idea
disable-model-invocation: true
---

The idea: $ARGUMENTS

You start the program, pass its questions on, and report back. The program does the
work, so do not build anything yourself.

`IDEAMILL` below means `node "${CLAUDE_PLUGIN_ROOT}/bin/ideamill.js"`.

1. If there is no idea above, ask for one and stop.
2. Run `IDEAMILL doctor`. If a line starts with `✗`, show what is missing and how to fix
   it, and stop. Lines with `–` only limit the run: mention them in one sentence.
3. Tell the user it uses their Claude usage, up to $30 by default, and that it will stop
   there. If they gave a limit, a folder or other wishes, turn them into the options listed
   by `IDEAMILL --help`.
4. Write the idea, exactly as given, to a new temporary file with the Write tool. Do not
   put it in a command: it may hold quotes or symbols. Then run
   `IDEAMILL make --detach --idea-file <that file>` and note the folder it prints.
5. Run `IDEAMILL status "<folder>"` until the questions appear, which takes about a minute.
   Show them as they are, each with its recommendation. Say that anything they skip, or
   everything after 10 minutes, will be decided for them.
6. When they reply, run `IDEAMILL answer "<folder>" Q1='…' Q2='…'` with only what they
   answered, in their words. Never answer for them.
7. Say it can be left alone now, and that `/ideamill:status` shows how it is going. If
   Claude is unavailable or a usage limit is reached, it waits, up to 24 hours in total, and
   carries on by itself. The result is one plain page at the top of
   `<folder>/.ideamill/report.md`: the verdict, how to open it, what is missing and the next
   step. Lead with that page when you report back.

Never run `publish`. It makes the product public, and only the user may do that, in their
own terminal.
