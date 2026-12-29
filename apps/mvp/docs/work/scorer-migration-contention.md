---
title: Retry score migrations when eval runs start together
owner: Codex
status: done
area: sdk
updated: 2026-12-29
links: [https://github.com/smithersai/smithers/issues/5528]
---

The shared ledger already retried transient write conflicts. The score ledger now uses the same bounded policy. Retrying the full migration pass lets a second opener read the first opener's committed progress.

A second SQLite connection took the write lock just before the scorer ledger was created. The original code failed with a locked database. After the fix, the retry applied all five migrations and reopening the same file applied none. In twelve runs with three processes starting together, only one process per run applied the five migrations.
