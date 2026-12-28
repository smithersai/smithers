---
title: Keep Markdown heading links distinct
owner: Codex
area: app
status: done
updated: 2026-12-27
links: [../../../../apps/maintainer-site/README.md]
---

Reserve each heading ID when it is assigned. Use the rendered paragraph for backlink text so diagnostics run once per link. Cloudflare reproduced the two failures and passed all 13 Markdown tests, nested backlink checks and a check for 4,000 distinct anchors.
