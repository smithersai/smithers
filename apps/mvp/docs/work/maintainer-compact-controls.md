---
title: Name compact controls and keep save errors readable
owner: Codex
area: app
status: done
updated: 2026-12-28
links: [../../../../apps/maintainer-site/README.md]
---

Compact tool buttons keep their full action names at 390 and 900 pixels. Save errors use the theme foreground so their text meets 4.5 to 1 contrast in both themes. Both browser regressions failed before the change. Cloudflare Chromium then passed 21 focused cases and 35 code tool checks with a temporary queue.
