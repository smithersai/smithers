---
title: Keep run card actions and failure reasons legible in narrow panes
status: done
area: tui
owner: tui-run-card-narrow
updated: 2026-12-28
links:
  - apps/tui/src/run-card-view.tsx
  - apps/tui/test/run-card-view.test.tsx
---

In a narrow Summary lane, the smithers-tui run card squeezed its action labels
together and a long title could hide the failure reason. Wrap whole controls
and use `⏎ Open` in the smallest lanes. When a failure would disappear or get
cut off, show the safe reason under the title using the two-line card summary.

Native renderer tests click Diff, Undo and Open at widths from 8 to 28 cells.
They also check wide titles, a stopped worker and the failure text on both
worker and flow cards. Both sides of the split Summary were checked with
truecolor, 16 colors and color disabled.
