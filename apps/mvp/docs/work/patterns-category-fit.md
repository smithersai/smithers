---
title: Keep Patterns controls and localized text in bounds
status: done
area: flows
owner: Codex
updated: 2026-12-27
links:
  - ../../../patterns-site/site/picker.css
  - ../../../patterns-site/menu-guide-browser.test.mjs
  - ../../../patterns-site/picker-polish-browser.test.mjs
  - ../../../patterns-site/patterns-library-browser.test.mjs
  - https://github.com/smithersai/smithers/actions/runs/52206924072
---

At 320 by 568 the category bar needed 260 pixels in a 258-pixel space.
Tighter button padding keeps all four categories on one line. Larger text
can wrap. A permanent second row moved the first search result's Open
button below the fold. The regression also clicks Use cases with enlarged
text at 320, 361 and 390 pixels without scrolling it into view.

The wider browser checks also caught an overlapping rule that hid the
Connect agent label on laptops between 1101 and 1180 pixels, and wide
Cyrillic and Arabic letters that ran past the edge of localized screenshot
rows. Keep the label visible and budget more width for those glyphs in
both the source and the generated export.
