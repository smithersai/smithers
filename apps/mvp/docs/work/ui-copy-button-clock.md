---
title: Check the CopyButton feedback deadline with a controlled clock
status: done
area: ui
owner: codex-desktop
updated: 2027-01-01
links:
  - packages/smithers/ui/tests/copy-button.test.tsx
  - packages/smithers/ui/src/copy-button.tsx
---

A 25 ms pause let the 20 ms reset beat the first assertion. The two deadline tests now advance Bun timers inside React act and restore real time after each case. Clicks and host promises still run normally.

The label and copied flag persist at 19 ms and reset at 20 ms. A local replay caught both a 19 ms and a 21 ms reset. All eight tests passed in order and shuffled, with real timers restored between tests.
