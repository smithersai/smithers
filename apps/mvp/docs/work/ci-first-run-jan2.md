---
title: Check replay refusals with timed preparation updates
status: done
area: build
owner: codex-chat-review
updated: 2027-01-02
links:
  - packages/ci/test/inventory/FirstRun.test.ts
  - packages/ci/test/cli/ReplayRefusal.test.ts
  - packages/ci/test/native/refusal.test.ts
  - packages/ci/docs/reference/cli.md
  - packages/ci/src/cli/Cli.vibe
---

The Mac run of testRest at 55659656 produced the documented ten-second preparation
update before two cross-platform refusals. Both commands still named the correct
platform in one line and exited with code 3. The test expected only the final diagnostic.

The shared test helper recognizes only complete leading preparation messages with
increasing elapsed times. It keeps the exact replay diagnostic, exit status and stdout.
Inventory and generation refusals still require their exact output. The Windows replay
now also checks exit 3 and empty stdout. The timer and deadlines are unchanged.

All 20 clock and CLI checks, four first-run process cases and seven native tests passed
on the mini. VibeLang and package formatting passed. These focused runs fall short of
whole-package coverage. Source lint found a separate runner assertion in Render.ts.
