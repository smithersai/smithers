---
"@smthrs/run-store": minor
"@smthrs/journal": patch
"@smthrs/engine-store": patch
---

`RunStore.heartbeat` accepts `freshForMs`. When the owner still holds the lease and its persisted heartbeat is at most that old, it reports `Updated` without a write. The engine fences each step this way with one heartbeat interval, so steps that start within a second of a renewal no longer commit one each. `RunStore.HeartbeatOptions` names the option type. `Consensus.guard` from `SqlConsensus`, called outside a transaction, no longer opens a write transaction for its read.
