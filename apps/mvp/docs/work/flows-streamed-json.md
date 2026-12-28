---
title: Format completed JSON after expanding a stream
status: done
area: flows
owner: Codex
updated: 2026-12-27
links:
  - ../features/patterns-studio.md
  - ../../../patterns-site/Flows-guide.md
---

Expanding a partial reply keeps later chunks expanded. When a complete
JSON result arrives, the output switches to formatted text and offers
**Show raw JSON**. The receipt preserves the original text and large IDs.

The new browser regression caught the stale toggle. It and two related
Chromium checks passed with the source playback UI and a serial step
fixture in place of the compiled engine.
