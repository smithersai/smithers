---
title: Keep terminal frames connected after a move
status: done
area: terminal-frame
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/ui/terminal-frame/docs/api.md]
---

A frame that loads a replacement window after a move reconnects with a
fresh document and retires its old stream. Escape and returning to the
terminal dismiss pending link confirmations. Wrapped URLs keep wide
characters that xterm moves to the next row. Trimming trailing punctuation
now counts each delimiter pair at most once.

Six regressions failed before the changes. The isolated Bun suite passed
69 tests with 100% line and function coverage. Source and test type checks
and the generated runtime check passed. The happy-dom test simulates the
replacement window. Browser reordering and a live shell were outside this
check.
