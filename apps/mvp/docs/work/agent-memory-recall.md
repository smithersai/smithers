---
title: Recover usable memory rows within the recall budget
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/agent/memory/docs/concepts/recall.md]
---

Recall skips a result if the entire budget cannot hold its metadata
and one code point. The first ordinary overflow still stops selection.
Keyword scans preserve this boundary when combining pages and banks.
Empty or unrepresentable matches no longer consume scarce result slots.

Opening selection tokenizes a candidate once. The local v1 embedding
uses unsigned counts only for complete cancellation. Stored vectors
remain unchanged until the host projects those records again.

Ten regressions failed on the original source. The expanded offline
run passed 266 cases, including the updated ranking property and SQLite
fixtures for namespace refusal, idempotent writes and snapshot replay.
The PostgreSQL matrix was outside this pass.
