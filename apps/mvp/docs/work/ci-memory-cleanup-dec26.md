---
title: Handle late directory entries in memory test cleanup
status: done
area: ci
owner: codex-release
updated: 2026-12-26
links:
  - packages/smithers/test/OperatorMemoryRefusals.test.ts
  - https://github.com/smithersai/smithers/actions/runs/52031399555/job/160880590084
---

Reproduce a transient ENOTEMPTY while removing a disposable memory store.
Keep the refusal checks, isolation assertions and persistent errors intact.

On the failing Linux shard, removal of the last .flows directory reported
ENOTEMPTY. In a local Node 26 experiment, adding a late entry during
recursive removal caused that error in all 12 trials. Five bounded retries
on removal cleaned up all 12 trials. This reproduces the filesystem race.
The identity of the original writer is unknown.

Limit retries to recursive disposal of these per-test roots, matching
NativeSandbox. The seven memory, isolation and cancellation files passed
all 28 cases on macOS. The separate hosted cancellation timeout still
needs investigation.
