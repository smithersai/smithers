---
title: Keep Flows drafts safe across tabs
status: done
area: flows
owner: Codex
updated: 2026-12-27
links:
  - ../features/patterns-studio.md
  - ../../../patterns-site/Flows-guide.md
---

My flows refreshes the saved list each time it opens. Each editor tracks the
version it loaded, including through Undo. When another tab saves a change,
an automatic edit keeps a separate draft and clears stale pattern links.
The editor tells the user how to fork the draft. Explicit saves still refuse
to replace a newer version.

All three two-tab tests failed on the old code and passed in Chromium after
the fix, together with four checks for touch editing, import, sharing and
draft export. The legacy recovery-origin test skips the editor origin.
