---
title: Balance the contract checks using Linux timings
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - ../../../../packages/repo-targets/ci/timings.json
---

Account for the cloud, recorder and RPC checks in the package shards.
Use the successful Linux run of all four wiring and contract targets, with
the command, input tree and per-target duration recorded alongside the data.
Regenerate the platform workflow and run the shard and cloud parity checks.

All 83 package selectors remain in the lane. Keep the local cloud commands
and exact tool assertions in sync with the package moves. Independent
fixtures exercise a move and a swap even if a later timing sample needs
only one operation.
