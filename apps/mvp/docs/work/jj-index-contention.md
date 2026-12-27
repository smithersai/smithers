---
title: Recognize Git index contention and document optional jj operations
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/flows/jj/README.md]
---

Check Git's index creation message using synthetic diagnostics. Clarify which
operations a caller can rely on when it receives a custom Jj implementation.

The isolated Cloudflare run reproduced five failures on the original files.
All 50 focused tests, the TypeScript check and formatting checks passed after
the changes. No live repositories or commands were used in the tests.
