---
title: Check final evidence decisions against a formal model
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../.smithers/flows/evidence/state/Decision.lean]
---

A shared check can be valid for one decision and inapplicable to another.
The MCP test primes a release, moves the answer clock back during a second
read and compares the resulting decisions. Before 28425d20f4 the future
reference stayed green. Before 5b83b36575 the answer counted a pass
against another revision. The new tests fail on both earlier readers.

Run `pnpm --dir .smithers/flows run verify:lean` with Lean 4.32.0. The
gate checks five theorems and compares the reader against 2,304 pairs.
The proof covers the freshness interval and pass counts for one reference
and one dependent with a shared lifetime. It assumes valid receipts. The
TypeScript implementation and transport are tested by execution.

The ordinary state tests also generate 512 pairs with variable lifetimes.
The state benchmark measures cold and cached calls with 31 checks against
an expired or mismatched reference and verifies the exact read counts.
