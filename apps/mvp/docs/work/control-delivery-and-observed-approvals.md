---
title: Keep Control deliveries independent and match observed approval decisions
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/control/README.md]
---

The pause client now follows the same local field rules as cancellation.
Approval projections use the first matching decision even if a stale
decision preceded it or the journal request arrived late.

Channel verification runs independently. Each coordinator serializes
verified deliveries by channel and key through receipt storage. Tests
cover a stalled verifier, a blocked decoder, duplicate delivery and
interruption of both an owner and a waiter.

Seven regressions failed before the fixes. All 60 focused offline tests
passed, including the README checks. Formatting and scoped type checks
passed. This run used no live transport or durable database.
