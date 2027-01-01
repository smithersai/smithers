---
title: "Recovery"
description: "One primitive repairs every failure on Smithers main: bisect, lock HEAD, then reorg and rebase."
---

> **Status:** this page describes the Smithers CI factory, which a published release does not include yet. The [quickstart](../getting-started/quickstart.md) covers the current release.

Smithers recovers from every kind of failure the same way:

**bisect → lock HEAD → reorg + rebase**

The same steps handle a runtime guard trap, a failed check on safe head, a broken cache entry, a failed [cold audit](heads.md#periodic-cold-audits), a pull request withdrawn from the [merge queue](queue.md) and local-first sync.

## Bisection

Smithers pins a bracket from the last verified revision to the failing one and audits the prefix first. It then probes revisions in between. Midpoints set the search order only: failures are not assumed to be monotone, so a fail, fix, fail sequence or an interaction between two changes is reported as such instead of blaming one author.

A probe can land on a revision that never ran on its own, for example one [UNRUN in Ultra-Fast Mode](queue.md#unrun). The probe is labeled `probe pass (originally UNRUN)` or `probe fail (originally UNRUN)`, never rewritten as if it had always run.

A suspected culprit is confirmed with an independent replay and a control that removes only that change. Flaky or infrastructure failures need two independent fresh passes to clear, and never blame a contributor.

## Locking HEAD

To change its own history, Smithers takes an exclusive, fenced lock on its internal main. The lock covers only Smithers' managed ref. It never touches your working checkout or GitHub main. Pushes that arrive while HEAD is locked are held durably, in order, and applied after the repair. Settlement to GitHub pauses until the repaired tip verifies.

## Reorg and rebase

Smithers removes the failing change from its main and rebases the later changes onto the last good revision. Original branches and their tips stay intact, and the repair keeps the old tip as a recovery ref. A change that needs manual edits to rebase stops the repair with the old tip intact and HEAD unlocked; Smithers never guesses a resolution.

The rebuilt tip runs every required check before safe head advances or GitHub moves.

## Same-revision repairs

When a runtime guard traps a shortcut (a dependency the build graph missed, for example) and the full checks then pass, the code was valid and the shortcut was wrong. Smithers records the missing edge in its private state and keeps the same revision. No commit is dropped and no contributor is blamed.

## Local-first sync

Your own clone follows the same rule. Sync finds the newest revision you share with the host's safe head and replays your private commits on top of it. Private commits are kept and your working directory is untouched; nothing private is published.
