---
title: Run jj diagnostic classification with a native test executable
status: done
area: build
owner: codex-chat-review
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53175439579/job/164666865936
---

Windows skipped all the diagnostic cases because the fixture was a shell
script. The same compiled jj fixture now exercises 21 cases on every host.
The other eight keep the POSIX checks for signals, pipe lifetime, output
pressure and executable permissions.

All 29 cases passed on macOS with Node 26.15.1 and Bun 1.4.1, including
a run with both binary overrides set before fixture setup. The test
typecheck and dprint passed. Windows coverage still needs a native run.

A combined run with the workspace, registration, cancellation and WASI
fixtures passed all 162 cases across the five files on macOS.
