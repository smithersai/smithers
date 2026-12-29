---
title: Keep line endings attached to the lines they describe during undo
status: done
area: tui
owner: Codex b855
updated: 2026-12-29
links:
  - ../../../tui/src/undoText.ts
  - ../../../tui/test/undo.test.ts
---

Refuse an undo as changed when the matched lines differ in their final
newline or CRLF bytes. Preserve unrelated lines, including later edits
outside the matched region. Check the captured receipt and the final file.
