---
title: Keep observed cache entries tied to a complete recorder
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - packages/smithers/build/build-cli/src/internal/ObservedReads.ts
  - packages/smithers/build/build-cli/test/ObservedUnstoredRegression.test.ts
  - packages/smithers/build/docs/workspace/caching.md
---

A working strace can still miss a file read. Keep the probe available for
diagnostics, and admit only the native supervisor or guarded strace to the
build cache. The fallback runs the target every time and reports why.

The regression seeds a sealed result, verifies a hit and then removes the
guard. It requires a fresh execution and a real failure after the undeclared
input changes. Run the recorder tests both with the native helper and in a
source checkout without it.

Keep the original HEAD-only map on traces. Readers of the newer setup map
also need the object-store probes. The declaration check must retain the
old field and its type. Verify the old digest after removing only the
additive declarations from the emitted file.
