---
title: Honor a Zig job's cache opt-out
status: done
area: ci
owner: taber-codex
updated: 2026-12-27
links:
  - packages/ci/src/inventory/GithubActions.vibe
  - packages/ci/src/generate/Toolchains.vibe
  - packages/ci/test/generate.test.ts
---

The original zprof job disables caching in setup-zig. The generated
workflow dropped the input and enabled the action's default. Carry the
opt-out through inventory, tool selection and rendering. Keep a shared
setup disabled when jobs disagree, and record the difference in the
conversion notes. Ignore requests from jobs outside the selection.

The declaration change adds one optional flag. Inventories without it
keep the existing defaults. The regression covers boolean and quoted
false, an inferred Zig version, explicit true, an omitted input, mixed
jobs and an excluded job. The change controls the host setup action.
It leaves the build engine's own cache policy unchanged.
