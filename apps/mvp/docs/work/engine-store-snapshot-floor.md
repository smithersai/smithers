---
title: Respect the compaction floor when reading snapshots
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/engine-store/README.md]
---

A deferred or clock capture below the compaction floor now fails with
`compacted`. The error carries the earliest sequence still available.
At the floor, capture uses the checkpoint. Above it, capture also folds
the retained journal entries through the requested sequence.

The tests use SQLite to check both capture paths and the inclusive boundary.
