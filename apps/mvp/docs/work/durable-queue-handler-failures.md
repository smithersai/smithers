---
title: Settle durable queue requests on handler failure
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/flow/README.md]
---

Queue workers now deliver synchronous handler failures through the same
completion path as failed effects. A failed race contender leaves a pending
signal or timer free to win when execution resumes.

Regression tests check worker completion counts, both signal orderings,
and wakeup after a timer.
