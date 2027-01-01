---
title: Protect debugger revisions when metadata is damaged
status: done
area: debugger
owner: chat-review-store
updated: 2027-01-01
links:
  - apps/debugger/src/core/Store.ts
  - apps/debugger/test/Store.test.ts
  - apps/debugger/test/Debugger.e2e.test.ts
  - apps/debugger/README.md
---

A missing or damaged revision index could make a save reuse a revision number
and replace existing script source or a skill document.

Script and skill saves now check that the index accounts for the revision
paths on disk. An inconsistent store reports `invalid_revision_history` and
keeps the files available for recovery. New revision paths are claimed
without replacing existing paths. A failed compile can discard its own
staged revision so the next save can use that number.

The focused filesystem tests cover malformed JSON, invalid JSON shape,
missing and stale indexes, rechecking before script commit, and retry after
discard. Eight regression cases failed on the original store. All 14 focused
tests pass after the fix, as does strict TypeScript checking of Store.ts.
The MCP test for resubmitting the source in a stale index still needs a full
workspace run with the engine store installed.
