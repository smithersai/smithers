---
title: Keep keyboard actions inside the open dialog
owner: Codex
area: app
status: done
updated: 2026-12-27
links: [../../../../apps/maintainer-site/README.md]
---

The shortcut sheet and attachment viewer keep keyboard commands inside the dialog. Dismissing either restores focus to the card with its selection and draft intact. A Chromium regression in a Cloudflare Sandbox reproduced the unintended submission on the original UI. All 19 focused checks passed on the fixed UI using temporary queue data and intercepted submissions.
