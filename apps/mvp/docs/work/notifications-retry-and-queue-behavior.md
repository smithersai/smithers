---
title: Honor renewed provider delays and acknowledge each alert opening
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/notifications/docs/concepts/alerting.md]
---

Each positive retry delay starts when the sink answers. The journal
keeps each renewed deadline across restarts. A zero delay uses the
normal retry path. Email and Telegram delivery preserve provider
delays for HTTP 408, 409, 429 and 5xx responses.

Acknowledging a short alert id records the current opening’s full id.
Replaying older records keeps the first person to acknowledge it.

Twelve regressions failed before the fixes. The offline check passed
98 tests with virtual time, SQLite and a local HTTP test transport.
The alert runtime reached full branch and line coverage in this check.
No notification was sent externally.
