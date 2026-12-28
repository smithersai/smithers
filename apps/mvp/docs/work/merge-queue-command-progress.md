---
title: Wake merge queue waiters when pending checks finish
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/merge-queue/README.md]
---

A restarted CI service reports only checks it was asked to run. The driver
now measures progress against that service's results so a saved pass cannot
hide the next completion. Decimal check times round to whole seconds.

The tests use simulated process handles and cover resumed runs, lost runs
and results that arrive between reading progress and waiting.
