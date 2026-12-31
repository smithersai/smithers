---
title: Remove incomplete Zig extractions on build failure
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/build/build-cli/scripts/fetch-zig.mjs
  - packages/smithers/build/build-cli/test/FetchZig.test.ts
---

A full Linux build volume left the verified archive and partial compiler
beside the cache. Require extraction failure to leave no staging files,
preserve the diagnostic, and never retry an invalid archive.

The new regression failed with two staging directories left instead
of the unrelated one. Let Node exit after cleanup on tar failure.
All 15 fetch and build cases passed locally. A separate Linux run
verified exit 1, the unpacking error, cleanup and the sibling's survival.
The focused cases alone fall short of the package coverage thresholds.
