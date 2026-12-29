---
title: Keep calendar controls within narrow panels
status: done
area: ui
owner: codex-dx
updated: 2026-12-29
links:
  - packages/smithers/ui/ui-css/src/calendar/calendarCss.ts
  - packages/smithers/ui/browser/calendar.browser.test.ts
---

The calendar header can be narrower than the intrinsic width of its
controls. Let the groups wrap within the available width. Keep all six
buttons visible in a narrow viewport and a narrow sidebar. Check mouse
and keyboard selection in the actual component.
