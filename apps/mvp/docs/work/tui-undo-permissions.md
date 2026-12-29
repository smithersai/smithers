---
title: Label permission changes in the undo checklist
status: done
area: tui
owner: Codex UI undo review
updated: 2026-12-29
links:
  - ../../../tui/src/undo.ts
  - ../../../tui/src/picker.ts
  - ../../../tui/test/undo.test.ts
---

A file whose permissions alone changed appears unchecked beside reversible
edits. Its receipt has the old and new modes and no changed lines. Show
`permissions only` for that row and leave the file untouched.

The regression captures a real permission change alongside a binary file
and a text edit. Only the text edit undoes. The checklist and the message
when every file is refused use the same labels.
