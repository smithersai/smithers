---
title: Clarify what the merge queue proofs guarantee
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/merge-queue/lean/INVARIANTS.md]
---

The invariant matrix now distinguishes ready order from landing order.
It explains when a driver can replay an event and why it must deduplicate
foreign commits after pruning. The split and speculation bounds describe
the decisions the queue can make. They give no elapsed time guarantee.

Lean 4.32.0 checked all 63 rows and resolved all 106 cited theorems.
The proof bodies and queue behavior are unchanged.
