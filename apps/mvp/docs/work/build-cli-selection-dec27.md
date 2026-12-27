---
title: Preserve diagnostic selection and workspace boundaries in incremental checks
status: done
area: ci
owner: Codex
updated: 2026-12-27
links:
  - packages/smithers/build/build-cli/test/TestUnits.test.ts
  - packages/smithers/build/build-cli/test/Mount.test.ts
  - packages/smithers/build/build-cli/test/ObservedReads.lean-diff.test.ts
  - packages/smithers/build/build-cli/spec/lean/observed_reads/ObservedReadsSpec/Record.lean
  - packages/smithers/build/build-cli/vitest.config.ts
  - packages/smithers/build/build-cli/test/CacheRemoteCas.test.ts
---

Exercise test selection, cache identity and workspace discovery at the CLI's
existing library boundaries. Keep the full coverage requirements in place.

The observed-reads reference model still emitted format 9 after the CLI
started requiring format 10. Keep the oracle sources and toolchain in the
test inputs. Preserve seed 9302, case 112, where the filesystem returned a
decomposed filename for a symlink and the in-memory tree used a composed one.

Five separate local Vitest processes ran Ansi, Label, GitHooksWriteFaults,
RemoteCacheTelemetry and CacheRemoteCas in that order. They took 21.674 s
without transform reuse and 15.541 s with an empty CI transform directory
on a macOS RAM volume. All 101 tests passed both times. The V8 coverage
maps and hit sets matched across all 156 files per run. These are single
local samples. The full target must still meet all four coverage thresholds.
