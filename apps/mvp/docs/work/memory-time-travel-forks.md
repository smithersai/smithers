---
title: Check fork eligibility and isolate memory store state
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/time-travel/README.md]
---

The memory store checks the parent and each reachable ancestor before it
forks. A running, claimed or owned run prevents the fork. Reclaimed fork
reservations still take precedence. Separate layer builds now start with
independent state.

The tests cover mixed ancestry, stale seeds, refusal without losing the
reservation, and isolation between builds.
