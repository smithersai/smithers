---
"@smthrs/cli": minor
"smthrs": minor
---

Continue a conversation without a terminal: `smthrs tui --continue --print "<prompt>"`. Print mode now saves its conversation, so a follow-up knows what was asked and answered, and a run that was killed or failed is continued from the steps it had taken. A worker that uses all of its frames without completing its task now fails, with **Resume** on its card and exit status 1 in print mode, instead of reading as done.

A worker in a repository now starts with the names of its files, so it does not spend its first calls listing directories. Print mode no longer asks a model for a caption nobody sees.

One call to a model server on this machine may take 1,800 seconds in all instead of 300, so a CPU can finish a long reply. A stream that is silent for 300 seconds still ends, except at `xhigh` and `max` effort.
