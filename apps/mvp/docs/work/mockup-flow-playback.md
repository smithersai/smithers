---
title: Keep historical flow demo controls in sync with the visible flow
status: done
area: flows
owner: Codex
updated: 2026-12-27
links:
  - docs/flow-builder/mockups/source/src/App.tsx
  - docs/flow-builder/mockups/source/test/transport.test.mjs
---

Play resumes the scripted demo after viewing a library snapshot. Restart and
Space at the end return to the first frame. Seeking clears manual selection,
while automatic steps preserve a selection or an explicit dismissal.

The code drawer keeps its scroll position during playback. Only references
to nodes in the active flow are clickable. The schedule summary counts the
displayed outcomes, and the failed frame shows its recorded error.

This change covers the source. The historical standalone HTML and figures
remain unchanged until a separate rebuild.

All seven source tests passed in an isolated Cloudflare Sandbox using Node 24.
