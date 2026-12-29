---
title: Verify the source files behind campaign coverage
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - ../../../../.smithers/flows/test/coverage-campaign/README.md
  - ../../../../.github/workflows/reliability.yml
---

Node reported full coverage with zero files when invoked from the repository
root. Run inside the campaign directory, check the LCOV source records and
keep the 100% thresholds. The nightly job needs a fresh checkout because the
CLI and flow tests write inventory snapshots.

On Linux all 27 tests passed with 100% of lines, branches and functions
covered in each module. The guard accepted the LCOV output and rejected
an empty report and each of five reports with one missing module.
