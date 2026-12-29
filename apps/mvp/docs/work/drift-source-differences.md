---
title: Show the first differing line in a generated file
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - https://github.com/smithersai/smithers/actions/runs/52411298752
---

The target index failed its drift check after the harness review scope
changed. The log said only that the file had changed. Report the first
differing line, line counts and bounded excerpts for both generators.
For a long line, show the part that differs. Keep the same comparison.

The Bun runner also needs an explicit relative path for a test under a
hidden directory. Verify the arguments with and without parallel workers
and run the two Cloud test files under the hidden GitHub directory.

All three Linux drift commands passed with 129, 1230 and 131 targets.
The API check matched 54 public packages. Rewriting the index a second
time produced no diff. The targets package passed type checking, lint
and its full test suite. Both Cloud files ran under Bun with 61 passes.
