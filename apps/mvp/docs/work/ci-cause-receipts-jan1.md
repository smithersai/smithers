---
title: List restored cause receipts in journal order
status: done
owner: codex-chat-review
area: sdk
updated: 2027-01-01
links:
  - packages/smithers/app-core/src/CauseReceipt.ts
  - packages/smithers/app-core/test/CauseReceipt.test.ts
---

Restored receipts can arrive in any order. The ledger now sorts the
snapshot by journal sequence. Equal positions keep their arrival order.
The first receipt and owner for each output still decide every lookup.

The reverse-order example now runs as an ordinary regression. The tests
also cover numeric ordering across 2 and 10, a tie, and a duplicate with
an earlier position and a different owner. The full app-core suite passed
all 77 tests with 100% coverage on all four measures. The pin register
no longer reports this test.
