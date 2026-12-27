---
title: Explain plan input changes and preserve planned array compatibility
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/plan/README.md]
---

Plan comparisons follow the upstream key through a rename. A changed
projection or upstream key still appears in the input report. The plan
format and stored keys are unchanged.

The first array typing change broke the action payload in BiomeCheck and
the argument list in PackagePlanner. Restoring the original array mapping
preserves those callers. Array length still records a path at plan time.
Resolve the array before computing on it.

An isolated Cloudflare check reproduced TS2345, TS2349 and TS2488 with the
affected caller signatures. After the correction, both focused TypeScript
checks, 36 tests and formatting passed. The checks covered all statements,
branches, functions and lines in Planned and PlanDiff.
