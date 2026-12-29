---
title: Keep the generated KPI markup current and isolate UI test documents
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - https://github.com/smithersai/smithers/actions/runs/52395786797/job/162082453870
  - ../../../../packages/smithers/ui/tests/views-generated.test.ts
---

A change to KpiStat affects the generated presentation bundle. Regenerate
the views and check the committed bytes. Run the component files in fresh
Bun environments so that a previous test cannot own the active document
or leave a portal attached. Keep the local and package commands aligned.

All 3,207 tests across 210 files passed in the isolated Linux run. The
three affected suites also passed in shuffled order with seed 8275.
The view generation check and target index matched.
