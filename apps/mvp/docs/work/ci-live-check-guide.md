---
title: Verify live check support before editing a GitHub workflow
status: done
area: ci
owner: Codex
updated: 2026-12-27
links:
  - ../../../../packages/ci/docs/getting-started/quickstart.md
  - ../../../../packages/ci/scripts/splash.browser.mjs
---

The quickstart now tells readers to check that their installed CLI supports
live checks and lists the flag used by the example. The browser test checks
both the setup prompt and the instructions under the live check heading.

The old guide failed the new source and browser assertions. All 17 focused
guide, reference and vocabulary tests passed after the edit. Chromium
passed on a local 320px fixture and caught each of three omissions. The
full site was not rebuilt.
