---
title: Check the committed workspace when selecting jobs
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - packages/ci/src/cli/Cli.vibe
---

The committed workspace decides whether a workflow job can be selected.
An uncommitted workspace file must leave the previous job selection
available. Once committed, the same selection must fail with the usage
code. An unfiltered replay must still work.

Keep the optional Git lookup in a separate effect. In a mixed run of
16 CLI suites the old conditional suspension left V8 with 253 visits to
the accepted case and a negative count for the refused case. Both paths
ran. Verify the counters with the CLI coverage configuration and run
`test/cli/job.test.ts` when changing selection.
