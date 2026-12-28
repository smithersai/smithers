---
title: Keep Flows exports consistent with the preview
status: done
area: flows
owner: Codex
updated: 2026-12-27
links:
  - ../features/patterns-studio.md
  - ../../../patterns-site/Flows-guide.md
---

ZIP files and workspace installs use the draft shown in the open preview.
Changing formats keeps the selected coding agent. Reopening the dialog
picks up background edits. Export reports misplaced slots and missing calls.
The CLI expands built-in components and rejects an absent install target.
Skills keep distinct non-Latin titles, punctuated roles and activation text.

Eight regression checks failed on the previous behavior and passed after
the fixes. Seven targeted Chromium checks passed, including reading all four
files from an origin-private workspace. The flow, component, theme, agent
diff and subflow suites passed 89 checks. One subflow execution check needs
the compiled browser runtime, which was absent from this source checkout.
