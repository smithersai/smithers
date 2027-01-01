---
title: Keep the reclaimed-attempt fixture's plan stable across test loaders
status: done
owner: codex-chat-review
area: build
updated: 2027-01-01
links:
  - packages/smithers/flows/engine-store/test/ReclaimedAttemptCache.test.ts
  - packages/smithers/flows/engine-store/test/fixtures/ReclaimedAttemptFlow.ts
---

The Node child and the Vitest survivor built different plans from the same
fixture. Vitest rewrote the imported Node.bindPlanned reference inside
the flow body. Comparing the recorded drafts and edges showed just one
difference, the digest of that body.

Building the typed continuation outside the body gives both loaders the
same plan. The journal sources remain distinct. After the survivor reclaims
the killed child's run, the test now checks that the journal still has the
child's one original plan entry with its identity and payload intact.

Before the change, three of five reclaim cases failed on each database.
With the change, all five and all ten plan identity cases passed on SQLite
and PostgreSQL, including the refusals for changed plans.
