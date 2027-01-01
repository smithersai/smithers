---
title: Unblock the cache transfer test and verify macOS replay
status: in-progress
owner: codex-chat-review
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53137378301
  - https://github.com/smithersai/smithers/actions/runs/53137378332
---

The cache concurrency case held both cold transfer slots while waiting
for a third request. It now releases each request when the second caller
joins the same transfer and checks the actual request counts. The timeout
reproduced on Node 26.15.1. The three focused suites passed 112 tests
on repeated runs, along with the build CLI type and format checks.

[The factory work](ci-factory-jan1.md) covers the cache refusal error.
