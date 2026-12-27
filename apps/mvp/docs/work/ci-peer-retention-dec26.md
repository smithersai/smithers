---
title: Check for lease releases across discovery retention
status: done
area: ci
owner: release-evidence-dec26
updated: 2026-12-26
links:
  - packages/smithers/test/NativeControlExternalPeerRecovery.test.ts
  - packages/smithers/test/fixtures/external-peer-scenario.ts
  - packages/smithers/test/support/peer-releases.ts
---

The detached-worker scenario could fail at settlement when retention
pruned a previously approved discovery round. Comparing the two lists
of release events also missed new releases deleted between reads.

Validate the observer's cleanup and install SQLite triggers in one
transaction before the stall. The fixture now checks committed releases
even after their runs have disappeared. An approved receipt may vanish
only with its run. Existing receipts must still match. The triggers and
their evidence table belong only to the temporary scenario database.

The regression covers paired deletion, a missing receipt for a retained run, an aborted
transaction and a new release pruned before settlement. Separate WAL
reader and writer connections also verified insertion and update paths.
