---
title: Unblock the cache transfer test and verify macOS replay
status: done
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

The macOS replay fixture runs a target that uses Seatbelt itself. It
has no outer jail, so the coordinator must never start. The test now
checks for zero launches and one successful cold execution. Linux still
stops the coordinator before dispatch and verifies recovery. All 18
coordinator and protocol tests passed on the Pro, as did dprint.

The separate actions/cache replay exceeded its nine-minute CLI limit
on the busy Pro. That run could not confirm the hosted spawn error.
