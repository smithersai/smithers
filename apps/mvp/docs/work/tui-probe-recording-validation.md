---
title: Keep existing probe recordings when validation fails
owner: Codex
area: ui
status: done
updated: 2026-12-27
links: [../../../../apps/tui/README.md]
---

Keep the previous JSONL recording when probe configuration fails validation. A valid run replaces the file just before starting the turn.

The Cloudflare fixture reproduced both truncations. All 12 probe tests passed with mocked host and model modules, including rejection, replacement and absent-path cases. The changed files passed dprint.
