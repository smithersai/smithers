---
"@smthrs/database": patch
"@smthrs/journal": minor
"@smthrs/engine-store": patch
---

With the fresh-lease heartbeat, a durable step on SQLite commits six transactions instead of ten.

- A nested `DurableWriter.write` with `readOnly` joins the open SQLite transaction instead of opening a savepoint. PostgreSQL keeps the savepoint, because a failed statement there aborts the whole transaction.
- `SqlConsensus` takes a free resource lease in one transaction and returns it in one. `Consensus.resourcePermit` accepts an optional `acquire`, of the new type `Consensus.AcquireLease`, from a strategy that can do the same.
- The engine store commits the carried snapshot record with the attempt it anchors, and the cache row with the completion it records. A configured `ArtifactSync` still publishes between the completion and the cache row. A cache row that cannot commit beside the completion is retried by itself and leaves the completion durable, as before.
