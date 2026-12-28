---
title: Validate Markdown limits and normalize opening fences
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/flows/core/README.md]
---

Markdown now rejects unknown effects, budget and sandbox fields while retaining the registry deadline extension. Skill fences accept trailing spaces and tabs with either line ending. The guide distinguishes the two lowering APIs.

Six regressions reproduced in an isolated Cloudflare Sandbox. The focused suite passed 33 tests with two skipped. Source and test TypeScript checks, the guide assertions and dprint passed. No live graph or full workspace run.
