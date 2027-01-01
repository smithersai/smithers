---
title: Keep shared configuration changes in predictive CI
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - packages/ci/src/predictive/WorkspaceChecks.ts
  - packages/ci/test/predictive/WorkspaceChecks.test.ts
  - https://github.com/smithersai/smithers/commit/c9124e8f0829142005cd56b00c6578127621e148
---

Verify both new planners through the public namespace and review the
release declarations. Shared compiler and dependency configuration must
invalidate narrow predictions even when a broad exclusion matches.

All ten new cases returned skip before the fix. Each now requires a full
check both alone and alongside a normal edit. The public example checks
a narrow answer first and then adds a shared compiler configuration.
All 49 planner and documentation tests passed. The focused run reported
the expected shortfall against coverage for the entire package.

Compared the emitted declarations with the previous release build.
The Predictive namespace adds WorkspaceChecks, exposing two functions
and the WorkspaceCheckSelection union. No existing signatures changed.
The release gate first rejected those two files and now matches all 54
public packages. Type checking, ESLint and formatting passed.
