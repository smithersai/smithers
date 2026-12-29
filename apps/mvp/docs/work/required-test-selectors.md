---
title: Count only test commands that can fail CI
area: build
owner: codex-dx
status: done
updated: 2026-12-28
links:
  - ../../../../packages/repo-targets/contracts/workflow-jobs.mjs
  - ../../../../packages/repo-targets/contracts/test-script-wiring.test.mjs
---

Use a standalone test command with literal quoted selectors in a required
step. The wiring check ignores disabled and advisory jobs, dry runs,
pipelines, shell lists and commands that run in the background. A wildcard
does not select an exclusive suite. Name it explicitly when it must run.

The regression fixtures include negative cases alongside a multiline
invocation so the guard also checks that valid ownership survives.
