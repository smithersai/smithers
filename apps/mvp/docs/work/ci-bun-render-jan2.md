---
title: Verify the runner selected for direct Bun steps
status: done
area: build
owner: codex-chat-review
updated: 2027-01-02
links:
  - packages/ci/src/generate/Render.ts
  - packages/ci/test/generate/ScheduleAndOverhead.test.ts
---

Package lint reported an unnecessary assertion at the direct Bun workflow's runs-on field.
Deleting it alone failed the source type check with TS2345. An array lookup can
return undefined. Check the selected runner before rendering the native sequence.

Three tests parse the emitted workflow and check the exact runs-on label for
ubuntu-latest, ubuntu-22.04 and ubuntu-24.04. All 35 scheduling and generation tests
passed on the mini. Both VibeLang projects, source lint and package formatting passed.
The filtered test run fell short of the coverage threshold for the entire test part.
