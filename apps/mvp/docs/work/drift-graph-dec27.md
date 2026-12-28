---
title: Share Smithers planning across per-commit drift checks
status: done
area: ci
owner: Codex
updated: 2026-12-27
links:
  - PACKAGE.ts
  - packages/repo-targets/contracts/drift-job.test.mjs
---

Keep a verdict for every commit. Share discovery between lint targets while
keeping declaration builds separate. Check all ten original targets against
the Cloud mirror and test that simultaneous failures stay visible.

The ten gate selections now run in three Smithers invocations. The middle
step still builds the packable libraries for the declaration comparison.
The workflow keeps the same setup, runner permissions, known-red policy
and failure conditions. The Cloud check still reports each gate separately.

The first run caught an unindexed CI runner guide and stale generated
documentation. Refresh the index and full documentation together when
adding package documentation. The two lint groups each expanded to the
same 129 targets as the separate steps on the comparison revision.

On a shared macOS build host the final five gates took 94 seconds in
separate processes after warmup. The grouped run took 66 seconds with an
empty target cache and 54 seconds with reuse. Load and source revisions
varied. Measure push-to-completion separately on the hosted runners.
