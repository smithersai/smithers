---
title: Keep a fresh replay on a single control database connection
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - packages/smithers/src/internal/NativeControl.ts
  - packages/smithers/test/NativeControlMaterialization.test.ts
  - packages/smithers/test/NodeComposition.test.ts
---

Activation needs a reader independent from the control writer while
cancellation holds that writer. Open it on first use and close it with
the host. Preserve the independent ownership and release checks, one
shared writer, and the checks for descriptor cleanup.

The three suites passed all nine selected cases. A fresh replay held
one handle. Local maintenance used one writer and one independent
reader. Both compositions closed every handle. Activation reused the
reader across changing claims and released it with the host. All three
native cancellation scenarios completed.

The scoped typecheck and dprint passed. The focused Vitest invocation
exited nonzero on the complete CLI package coverage thresholds.
