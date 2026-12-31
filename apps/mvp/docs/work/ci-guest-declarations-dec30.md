---
title: Verify the sandbox workdir helper declaration
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/flows/sandbox/src/internal/rootedPath.ts
  - .smithers/flows/release/fixtures/public-api-baseline.json
---

Drift reported a new declaration for the internal Windows workdir
predicate. Compare the release compiler's output before and after the
change and confirm that no published entry point changed.

The pinned release compiler reproduced the existing digest on the old
source. The single addition is isWindowsWorkdir(string) returning a
boolean. The package blocks ./internal/* and exposes the same entry
points. Updated only this declaration's record for the sandbox.
