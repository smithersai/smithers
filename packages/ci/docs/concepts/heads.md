---
title: "Two heads"
description: "Unsafe head, safe head and GitHub main: where you can continue, what has passed and what reached GitHub."
---

> **Status:** this page describes the Smithers CI factory, which a published release does not include yet. The [quickstart](../getting-started/quickstart.md) covers the current release.

Every Smithers CI screen, command and agent response answers three questions, in this order:

1. **Where can I continue?** Unsafe head.
2. **What has deterministically passed?** Safe head.
3. **What actually reached GitHub?** GitHub main.

## Unsafe head

Unsafe head is the newest revision Smithers has integrated. Later work can build on it immediately. Fast checks run on every commit, in the order most likely to surface a failure early, and runtime guards watch the shortcuts they take.

Unsafe head is speculative. Its history can still be reorganized by a [repair](recovery.md), and it is never labeled as passed.

## Safe head

Safe head is the newest revision whose required checks all hold on that exact tree: each one has a fresh deterministic pass or a verified reuse of an identical earlier pass. Smithers freezes the required set before it filters anything, so an empty or partial set never counts as a pass.

Counts stay separate: **passed fresh**, **reused**, **failed**, **pending** and **not run early**. "Included in verified tip X" means ancestry only. It never means a revision passed on its own.

## Leapfrogging

Safe head does not walk forward one commit at a time. When unsafe head moves, verification starts on the newest tip. If that tip passes, safe head jumps straight to it and the revisions in between are covered by ancestry. If it fails, Smithers [bisects](recovery.md#bisection) to find the first failing change.

## GitHub settlement

GitHub main is what Smithers last observed on GitHub, with the SHA and a UTC time. When you connect a repository and approve it, GitHub main fast-forwards to safe head. Smithers never force-pushes GitHub main.

| State     | Meaning                                                                                                     |
| --------- | ----------------------------------------------------------------------------------------------------------- |
| local     | No GitHub connection. Nothing is written to GitHub.                                                         |
| observing | Reading GitHub main without writing.                                                                        |
| waiting   | A verified revision is ready; settlement is not due or not approved.                                        |
| sending   | A fast-forward is in flight.                                                                                |
| settled   | GitHub confirmed the SHA. Only this state means it reached GitHub.                                          |
| contested | A settled SHA's proof was later revoked. Settlement pauses until a verified forward fix lands on top of it. |

## Periodic cold audits

A cache can be wrong in ways no single run shows. On a schedule (every 24 hours by default), Smithers verifies safe head again with every cache bypassed. A failed audit revokes the affected proof, moves safe head back to the latest independently verified revision and starts a [repair](recovery.md). A revision that already reached GitHub is shown as contested, not rewritten.
