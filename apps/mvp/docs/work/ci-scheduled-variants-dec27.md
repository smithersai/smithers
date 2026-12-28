---
title: Report workflow targets left without a scheduled runner
status: done
area: ci
owner: coverage-dec27
updated: 2026-12-27
links:
  - packages/ci/src/generate/Render.ts
  - packages/ci/src/apply/Unscheduled.vibe
  - packages/ci/docs/reference/cli.md
---

Compare the generated targets with the runner matrix. Keep intentionally
partial migrations explicit and preserve the existing upstream checks.

The generated map now counts a label only on a compatible runner, taking
explicit leg selections into account. The JSON preview reports retained
steps without a target per variant. Mixed Windows matrices name the
affected variants in the generated notes. Keep the original workflow for
these checks. The preview reports scheduling only.

A Cloudflare run passed 328 generator, replay summary and selected CLI
tests, including the mixed matrix before and after applying files.
The source and changed tests passed a focused type check. Formatting
passed for the touched TypeScript and CLI documentation.
