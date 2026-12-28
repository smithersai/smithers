---
title: Discard pending undo plans when switching conversations
status: done
area: tui
owner: Codex
updated: 2026-12-27
links:
  - ../../../tui/src/app.tsx
  - ../../../tui/test/app-diff-focus.test.tsx
---

Reading the files for an undo can finish after the user starts a new chat
or resumes a saved one. The TUI now checks that the session writer which
requested the plan still owns the result before opening the checklist,
recording an empty undo or showing an error. Reopening the same session
also creates a fresh writer.

The native regression holds the plan until after `/new`. Before the fix the
old checklist reappeared. With the fix the new composer accepts a draft and
the old file stays unchanged.
