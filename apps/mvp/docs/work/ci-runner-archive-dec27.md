---
title: Measure a compact Linux runner for generated jobs
status: done
area: ci
owner: taber-codex
updated: 2026-12-27
links:
  - packages/ci/scripts/stage-ci-runner.mjs
  - packages/ci/test/package/runner.e2e.mjs
  - packages/ci/docs/operations/runner-archive.md
---

Measure how much of a fresh CLI installation a generated Linux job needs.
Keep the generated file checks, native recording, cache keys, failure
propagation and recovery. Validate an extracted archive outside the checkout.

The opt-in packaging script produces a reproducible archive for managed
Linux x64 jobs. The default npm installation and generated YAML are unchanged.
Cloudflare ran the release test on Node 26 with 1.0.0-rc.29. Two packs
produced identical 20,797,880-byte archives. A generated job ran with
the native recorder, the full install reused its result, both detected a
bad input and the restored input hit the original key. The release test
also covers stale files, linked inputs and refusing to overwrite an archive.
Recheck before using a different release or workload.
