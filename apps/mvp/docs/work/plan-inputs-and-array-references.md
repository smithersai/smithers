---
title: Explain plan input changes and type planned array lengths
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/plan/README.md]
---

Plan comparisons now follow the upstream key through a rename. A changed
projection or changed upstream key still appears in the input report. Array
and tuple lengths stay symbolic in TypeScript until execution resolves the
value. The plan format and stored keys are unchanged.

In an isolated Cloudflare Sandbox, the original source failed two attribution
tests and produced four type diagnostics in the array regression. The fix
passed 36 focused tests and both scoped TypeScript checks. Both changed
source files reached 100% statement, branch, function and line coverage.
