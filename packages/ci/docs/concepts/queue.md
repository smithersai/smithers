---
title: "Merge queue"
description: "The speculative merge queue and Ultra-Fast Mode, with every omitted revision marked UNRUN."
---

> **Status:** this page describes the Smithers CI factory, which a published release does not include yet. The [quickstart](../getting-started/quickstart.md) covers the current release.

Queued pull requests integrate onto [unsafe head](heads.md#unsafe-head) in order. Each one builds on the one before it, so later pull requests do not wait for earlier ones to verify. Safe head [leapfrogs](heads.md#leapfrogging) to the newest tip that passes.

## Ultra-Fast Mode

When the queue is long or the CI budget is under pressure, Ultra-Fast Mode groups low-risk pull requests. Checks run on the group tip; the revisions inside the group are not checked individually.

A pull request joins a group only when:

- the combined upper risk bound stays under the configured limit,
- it edits no protected path, and
- a general model review, which can veto but never approve, raises no objection.

Pull requests that edit protected paths run on their own. Mode changes always state a literal reason, such as "Idle · queue below threshold".

## UNRUN

Every revision inside a group shows **UNRUN · Ultra-Fast Mode**. UNRUN is a scheduling decision, not a check result:

- it is never green and never cached,
- it never satisfies a required per-revision check, and
- "Included in verified tip" on it means ancestry only.

Smithers still derives every revision: it reads its inventory and required checks and ranks its risk, so a later pull request inherits checks an UNRUN one introduced. If a repository requires a passing check on every SHA, Ultra-Fast Mode does not group it.

## When a group tip fails

Smithers [bisects](recovery.md#bisection) the group. Probes on UNRUN revisions are labeled as originally UNRUN. The failing change is removed and the rest rebased, as in every [repair](recovery.md).

## Withdrawing a pull request

Withdrawing a queued pull request is also a repair: HEAD locks, the change comes out and later ones are rebased.
