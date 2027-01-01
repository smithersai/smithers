---
title: Repair factory and cross-platform CI on the January 1 revision
status: in-progress
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53137378301
  - https://github.com/smithersai/smithers/actions/runs/53137378332
  - https://github.com/smithersai/smithers/actions/runs/53137378309
---

Reproduce the Linux factory, generated input, release and conformance
failures. Check each Windows shard independently, keeping the same
assertions, host coverage, permissions and deadlines.

## Build inputs and cache cleanup

Regenerated the target index from the workspace declarations and checked
that it retained all existing file inputs. Cold runs use a dedicated Go
cache directory. Quarantine refusal now preserves the key, HTTP status
and original diagnostic as a tagged failure. The 43 focused build tests
and tracked hygiene check passed on macOS.
