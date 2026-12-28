---
title: Explain replay cache snapshots in the command reference
status: done
area: ci
owner: Codex
updated: 2026-12-27
links:
  - ../../../../packages/ci/docs/reference/cli.md
  - ../../../../packages/ci/src/replay/Replay.vibe
---

The command reference now explains why selecting a variant or targets keeps
the cache snapshot. Skipping the extra check of generated files leaves the
snapshot decision unchanged.

The new reference assertion failed on the old text and passed after the edit.
All seven vocabulary tests and eight isolated guide checks passed.
