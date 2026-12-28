---
title: Preserve Flows block identity and warnings on Undo
status: done
area: flows
owner: Codex
updated: 2026-12-27
links:
  - ../features/patterns-studio.md
  - ../../../patterns-site/Flows-guide.md
---

Undo and Redo now restore block identifiers with the draft. A validation
warning follows its block across history changes, even when another problem
temporarily hides the invalid field.

Three Chromium checks reproduced the defects before the fix. All ten focused
browser checks and five agent diff tests passed afterward. The warning cases
cover phone and desktop layouts.
