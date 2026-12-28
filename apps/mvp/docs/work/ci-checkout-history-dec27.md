---
title: Keep full checkout history when all selected jobs request it
status: done
area: ci
owner: taber-codex
updated: 2026-12-27
links:
  - packages/ci/src/inventory/GithubActions.vibe
  - packages/ci/src/generate/Steps.vibe
  - packages/ci/src/generate/Render.ts
  - packages/ci/test/generate/Round2.test.ts
---

A converted job that asked for all history could only see the tip.
This changes the result of commands that inspect earlier commits or tags.
Carry the request from inventory into the shared checkout when all jobs
agree. Keep credential persistence disabled. Jobs with a partial depth,
an ambiguous input, or repeated checkouts keep the previous behavior.

The regression covers numeric and quoted zero, mixed depths, a late or
repeated checkout, a partial depth, a dynamic depth and invalid tag inputs.
Full history can increase the cost of checkout. This change preserves the
workflow's Git inputs and makes no claim about reducing that cost.
