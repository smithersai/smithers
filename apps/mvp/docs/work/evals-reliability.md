---
title: Keep evaluation failures and scoring deterministic
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/agent/evals/docs/api.md]
---

Prompt optimization now surfaces a failed case before ranking a partially scored candidate. Inconclusive observations remain outside the mean. Unprintable executor and scorer values have a fallback diagnostic. Order-only scorer batches require an array.

Backtests validate requests before cloning and count non-finite measurements as missing. Offline tests reproduced ten failures across these paths. Existing examples pin the treatment of inconclusive scores and the pairing order for repeated observations.
