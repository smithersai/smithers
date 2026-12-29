---
title: Refresh site navigation and artwork when shared files change
owner: Codex
area: app
status: done
updated: 2026-12-28
links: [../../../../apps/site/README.md]
---

The site build now tracks the script for the product menu and the panorama on the home page. A Cloudflare Sandbox reproduced the stale input on the old declaration. The planner test passed with both inputs, and target index generation and lint passed. A separate sandbox verified the site row and formatting. The full Astro build was not run.
