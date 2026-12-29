---
title: Preserve directory suffixes when classifying failed opens
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - packages/smithers/build/build-cli/src/internal/ObservedReads.ts
  - packages/smithers/build/build-cli/test/ObservedReads.test.ts
  - packages/smithers/build/build-cli/test/ObservedReads.lean-diff.test.ts
  - packages/smithers/build/build-cli/spec/lean/observed_reads/ObservedReadsSpec/Trace.lean
  - packages/smithers/build/build-cli/spec/lean/observed_reads/ObservedReadsSpec/Soundness.lean
---

Opening a regular file with a trailing slash or slash-dot returns ENOTDIR.
The file can still be a dependency. Decode the trace argument before
testing its suffix, then normalize the path. Retain the file for both
literal and escaped suffixes. ENOENT still means absence, and an ordinary
child path through a regular file is still missing.

A path absent at both ends of a run can appear later. Report that it now
exists. A previously observed file removed by the run has a distinct
prior value and can change. The differential test checks both messages.

With Lean 4.32.0 on PATH, run the following from the build-cli package.

```sh
pnpm exec vitest run test/ObservedReads.lean-diff.test.ts test/ObservedReads.test.ts
```

Check the per-file counts and the separate package coverage verdict.
The comparison must preserve supplementary characters beside escapes.
A skipped file cannot establish agreement with the reference model.
