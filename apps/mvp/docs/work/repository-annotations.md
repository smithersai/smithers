---
title: Keep keyboard input in code annotations and show read-only highlights
status: done
area: ui
owner: Codex
updated: 2026-12-29
links: [../features/repo.md, ../../../../packages/smithers/ui/repo-view/docs/api.md]
---

Arrow keys in an annotation moved the code cursor. Enter reached the
file’s keyboard shortcuts too. The file now handles only its own keys.

In `@smthrs/repo-view`, a file highlighted on the main thread now keeps
token positions when it shows a mark, cursor or hover card without any
gesture handlers. The file stays outside the tab order.

The CodeFileView tests cover both cases. In Chromium, ArrowLeft then
Enter at the end of `nice` split the comment after `nic` without moving
the code cursor. The same check verified the highlight, outline and hover
card on the requested word and normal keyboard navigation in the file.
