---
title: Preserve commit callbacks through cancellation
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/database/README.md]
---

If SQL commits while the caller is being interrupted, the writer still
publishes updates after releasing its permit. Released savepoints pass
their callbacks to the parent transaction. A read transaction that fails
to commit reports a typed SQL error and attempts rollback.

The SQLite tests exercise interruption during commit and savepoint release,
reentrant writes from callbacks, and connection reuse after rollback.
