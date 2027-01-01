---
title: Click the review summary after the inspector closes and the canvas refits
status: done
area: build
owner: codex-chat-review
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53192228642/job/164742747411
  - apps/patterns-site/component-summary.test.mjs
---

Closing the inspector expands the canvas by 306 CSS pixels at 1420 × 1000.
The first summary lane moves 153 pixels right when the resize observer runs.
A click at the old center then hits the canvas and leaves the inspector empty.

The test now waits for the browser to finish the resize before measuring
the click. Six consecutive runs of the review case and the four other
cases in the file passed on the local site with Chrome Canary. The
existing six-second locator timeout and all assertions are unchanged.
