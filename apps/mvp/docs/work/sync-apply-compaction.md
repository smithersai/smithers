---
title: Keep sync application failures separate from checkpoint recovery
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/sync/docs/concepts/replay-then-follow.md]
---

Each subscription identifies its own read and follow failures. If `apply`
forwards a compaction error from a nested subscription, the caller sees that
error and both cursors stay at the last successful entry.

The regression cases exercise a nested subscriber during catch-up and live
follow. A separate case checks that live compaction still restores the
checkpoint and replays the remaining entries.
