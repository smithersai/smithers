---
title: Run the Patterns Studio browser regressions on site changes
status: done
area: flows
owner: Codex
updated: 2026-12-27
links:
  - ../../../../.github/workflows/patterns-browser.yml
  - ../../../patterns-site/menu-guide-browser.test.mjs
---

The Patterns browser job checks canvas fit, code selection, creator themes and menu navigation
on pull requests and pushes to main that change the site or its setup. It can
also run on demand. The catalog link target stays independent of Chromium.

Run the four files serially. The menu suite writes the shared site bundle.
Actionlint passed, and all 54 cases passed in Chromium with a fresh bundle
from the workspace sources. The local run used Node 26.10.0 and focused
dependencies. The workflow uses the repository's Node and pnpm pins.
