---
title: Keep setup options local to each generated CI job
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - packages/ci/test/generate/NamedSetup.test.ts
  - packages/ci/src/generate/Toolchains.vibe
---

When two jobs pin the same uv release and one requests caching, the
generated workflow must keep two legs and emit the cache setting only
for the job that requested it. Read back the YAML and check the exact
step for each target in both job orders.

The original package run left line 168 of Toolchains.vibe uncovered.
The focused generation and live checks passed all 545 tests in 40 files
with full statement, branch, function and line coverage of Toolchains.vibe
and Check.vibe.
