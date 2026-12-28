---
title: Keep focus visible inside collapsed disclosures
owner: Codex
area: ui
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/ui/ui-css/README.md]
---

Draw keyboard outlines inside collapsed controls so the wrapper cannot clip them. Include padding in standalone widths and keep pressed link backgrounds transparent. Cloudflare reproduced 28 failures, then passed all 188 tests and checked focus pixels in both regular and forced colors, seven narrow-screen widths, type checks, matching declarations and new-test formatting.
