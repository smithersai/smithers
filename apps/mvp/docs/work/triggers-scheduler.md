---
title: Preserve pause boundaries and poll timing across scheduler ticks
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/agent/triggers/docs/concepts/policies.md]
---

Both bundled stores now retain the most recent resume time, separately from
registration and last fire. This prevents disabled boundaries from replaying
after a restart or a failed tick. Migration 0007 adds a nullable column.

The durable timer rounds polling up to an integer millisecond. The default
freshness window allows for one longer launch deadline. An explicit window
still wins.

Verified with 42 focused tests using virtual time, synthetic failures and
in-memory SQLite, including a schema upgrade. No live scheduler, runner or
PostgreSQL service ran.
