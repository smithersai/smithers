---
title: Verify restored files and CI receipts on warm checks
status: done
area: build
owner: Codex
updated: 2026-12-27
links:
  - packages/ci/test/live/Output.test.ts
---

Check both the executable and the command API against the same Git repository. Verify that a warm build reports the same keys and restores the expected bytes. Reject a missing machine and preserve an existing local directory.
