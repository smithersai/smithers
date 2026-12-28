---
title: Use the configured web app host in deployment checks
status: done
area: docs
owner: Codex
updated: 2026-12-27
links:
  - ../infrastructure.md#domain
  - ../../../sh/README.md
---

Upgrade checks now read the current build from the configured web app
origin. The guide covers custom domains and the Worker URL. The new
regression failed on the previous text. All three quickstart checks passed
with the correction.
