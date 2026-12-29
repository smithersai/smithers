---
title: Check proposed changes and browser review on the installed Factory
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - apps/mvp/scripts/factory/setup.mjs
---

The standalone installation supplies the dependencies used by review.
Run the proposal, reference and browser tests against that installation
alongside the existing journey and Factory cases. Use the checkout's
Playwright and Chromium for the review.

The test inventory counts an installed script only after a required
setup command on that runner. Test the opposite order, another job,
an ignored step and a path outside the copied directory.

The clean installation passed 10 proposal and reference cases, one
browser case, 25 Factory cases and five journey cases. The wiring suite
passed 26 cases and the receipt suite passed 31.
