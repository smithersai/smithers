---
title: SQLite durable append latency
status: done
area: sdk
owner: Codex product health
updated: 2027-01-01
links: [../benchmarks.md, ../../../../packages/smithers/flows/database/docs/concepts/write-boundary.md]
---

The Node SQLite client reuses fixed BEGIN IMMEDIATE and COMMIT statements. The driver still owns locking, rollback and savepoints. A successful write skips retry setup. Journal rows use the same validation schemas in one synchronous decode.

On the 1,024-entry Uphill workload in a Cloudflare Sandbox with Node 26.15.1, the driver prepared 2 statements during append, down from 2,050. Both versions executed 4,096 statements in 1,024 write transactions. A separate Linux trace recorded 1,040 successful WAL syncs and eight database file syncs in each version, including checkpoint work. Reopen and SIGKILL recovery tests cover acknowledged rows.

The 0.5 ms p95 goal remains open. In the initial profile the native COMMIT call alone took about 0.47–0.54 ms at p95. Repeat the scheduled benchmark on matched storage and compare the complete receipt, including validation and publication. Keep WAL and FULL sync enabled.
