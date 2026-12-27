---
title: Cover workflow discovery and Go package list boundaries
status: done
area: ci
owner: Codex
updated: 2026-12-27
links:
  - packages/smithers/build/build-cli/test/FactoryProjectionDiscovery.test.ts
  - packages/smithers/build/build-cli/src/FactoryProjectionExec.ts
  - packages/smithers/build/build-cli/test/GoExecPlanEdges.test.ts
---

Exercise missing, unreadable and oversized entries on a real filesystem.
Check that each refusal identifies the workflow instead of omitting it.

Verify that Go package and test plans share probes without retaining rows
that lack import paths. Both plans must read the same compiler inputs.

Linux and macOS each passed the 29 factory cases, including the exact
byte limit, and six Go planning cases. FactoryProjectionExec reached
100% on all four coverage measures. The full CLI gate remains separate.
