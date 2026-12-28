---
title: Finish pending browser requests when the scope closes
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/platform-browser/README.md]
---

Interrupt outstanding engine requests on shutdown while allowing the runs stream to finish normally. Retire workspace reads with the dispatcher and preserve the last snapshot when JSON omits an input. Cloudflare reproduced three regressions and passed 71 tests, scoped type checks, unchanged declarations and dprint.
