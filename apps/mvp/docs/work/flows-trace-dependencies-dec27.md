---
title: Inspect planned inputs from a recorded workflow step
status: done
area: flows
owner: coverage-dec27
updated: 2026-12-27
links:
  - apps/patterns-site/runtime.mjs
  - apps/patterns-site/site/run-trace.mjs
  - apps/patterns-site/Flows-guide.md
---

Show planner dependencies alongside recorded step evidence. Keep the
source revision explicit when navigating between steps and code.

The planner records step IDs and input roles for sequence state, named
references and parallel joins. Debug links to these producers at the
current timeline position. The source generator identifies each action
declaration during emission. Draft or lane changes invalidate the links.
The view skips dynamic connections it cannot identify and recordings
without plan metadata.

Cloudflare ran 112 tests across six files. These included real engine
runs and Chromium checks for reloading history, following a named input,
highlighting its source, avoiding stale links and retaining phone controls.
