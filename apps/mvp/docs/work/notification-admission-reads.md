---
title: Read a newly admitted notification once
status: done
area: flows
owner: codex-dx
updated: 2026-12-28
links:
  - ../../../../packages/smithers/notifications/src/NotificationQueue.ts
  - ../../../../.smithers/flows/test/coding-steering.test.ts
---

A serialized admission checks for intervening events, writes one row and
reads the stored payload back to validate its address after redaction.
Reuse that row for the fold. A duplicate still loads committed evidence.
Publish the fold only after the outer transaction commits so rollback and
retry cannot reuse a provisional acknowledgement.

The queue test counts exactly 60 returned entries for 60 admissions and
121 pages including the final pending read. The factory steering test
retains the same bound after 100,005 unrelated journal events.
