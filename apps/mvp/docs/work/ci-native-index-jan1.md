---
title: Include native decomposition in CI review inputs
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/ci/src/decompose/Native.vibe
  - .smithers/target-index.json
  - https://github.com/smithersai/smithers/actions/runs/53200756603/job/164747126751
---

The generated target index missed Native.vibe after CI split its decomposition
logic. Running the index check reproduced five lines of drift. Regenerating
with `pnpm run target-index` restored that file to the change filter, context
and target inputs. Removing only its four references reproduces the previous
index byte for byte.

The three remaining formatting changes align the TUI guide table, sort
scorer test imports and wrap a target import. All 68 package formatting
checks passed. The scorer cases ran against SQLite and PostgreSQL. The
PostgreSQL replay benchmark exceeded its 15-second limit under load and
remains open. No threshold or database fixture changed.
