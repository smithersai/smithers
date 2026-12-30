---
title: Surface failures on shared debugger source lines and bound rerun requests
status: done
area: debugger
owner: portfolio-quality-b855
updated: 2026-12-30
links:
  - apps/debugger/src/ui/App.ts
  - apps/debugger/test/App.test.ts
  - apps/debugger/README.md
---

A source button now selects the first failure on its line, falling back
to the first call. The Steps list still exposes every call. Storing the
step index with each line also removes repeated scans of the step list.

A toolbar click and the `r` shortcut share one pending start. Both require
a root frame. Resolving a lookup for another script cannot release that
start. The component tests cover failure selection, repeated shortcuts,
retry after a refusal, opening the new run and an overlapping lookup.
