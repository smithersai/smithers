---
"@smthrs/effect-tanstack-db": minor
---

A failing observer no longer refuses the write it was told about, and streams end with their scope.

- A predicate that throws in `awaitRow` is a defect of that call. A failing `LiveQuery.observeSync` callback or
  `onSyncCommit` is logged as `collection observer failed` and counted in the new `Collection.observerFailures`.
- `changes` and `LiveQuery.rows` end when the scope of what they read closes. Before, their readers waited forever.
- `isSynced` and `pendingWrites` count an outbox's writes, ones restored after a restart included.
- `Persistence.layer` keeps rows in memory when `coordinator` or `make` throws, and closes a database that opens after
  the layer was interrupted.
- Log lines name a failure's `_tag` only when it is a short identifier.
