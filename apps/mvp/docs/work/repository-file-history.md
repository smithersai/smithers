---
title: Keep Undo with its file in the branch editor
status: done
area: ui
owner: Codex
updated: 2026-12-29
links: [../features/coedit.md, ../../../../packages/smithers/ui/repo-view/docs/api.md]
---

Switching directly between two open files could let Undo delete existing
text from the second file. The editor also kept announcing the first path.
The branch editor now scopes history to the shared file ID. A peer edit or
a new label for the same document preserves the local Undo history.

In the diff view, selecting a file inside a real `a` or `b` directory
now takes precedence over interpreting that directory as a patch prefix.

The focused CodeEditor and PierreDiffView suites covered both regressions.
In Chromium, typing `!` before `alpha`, opening a file containing `!beta`
and pressing Undo previously sent `beta` as an edit. The second file now
keeps `!beta` and sends no edit. Undo on the same file still preserves a
peer's addition. These checks covered the components in isolation.
