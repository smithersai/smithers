---
title: Distinguish a handled stop from forced Windows termination in coverage
status: done
area: build
owner: codex-dx
updated: 2026-12-30
links:
  - packages/repo-targets/bun-coverage/coverage.test.mjs
  - packages/repo-targets/bun-coverage/fixtures/signal-parent.ts
  - packages/repo-targets/bun-coverage/fixtures/signal-child.ts
---

The Windows job recorded a signal exit in the Node API and 143 in Bun.
Require the real signal and the refusal of incomplete coverage on forced
termination. Preserve the handled exit and its coverage on both APIs.

All 76 collector tests passed on macOS under Node 26.15.1 and Bun
1.4.1. Both spawn APIs now exercise a handled stop over stdin, a real
signal with a handler installed and an unhandled signal. On forced
termination, check the parent and child exit records even when the
collector rejects the report. The Windows result still needs CI.
