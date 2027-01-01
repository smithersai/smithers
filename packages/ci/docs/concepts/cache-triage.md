---
title: "Cache health"
description: "How Smithers sorts cache hits and misses: repair catastrophic breaks, fix actionable misses, silence expected patterns."
---

> **Status:** this page describes the Smithers CI factory, which a published release does not include yet. See [caching](cache.md) for the current release.

Smithers records every cache lookup, hit or miss, from two layers: the fast classifier on unsafe head and the strict build engine on safe head. Each lookup has a cause. Smithers sorts the unexpected ones into three paths.

## Catastrophic breaks

A false hit (a cached pass that a fresh or [cold](heads.md#periodic-cold-audits) run contradicts) or a missed regression is catastrophic. It cannot be silenced. Smithers quarantines the cache generation the result came from, everywhere it could be read, before removing the entry. It revokes any proof that used it and starts a [repair](recovery.md).

## Actionable misses

A miss that costs time without a reason, such as an environment variable the target never reads, becomes a fix case. An agent proposes a change to Smithers' private build graph. The change lands only after independent checks show the target still behaves the same, with its inputs perturbed and with every cache bypassed.

## Expected patterns and silencing

Some misses are inherent. A target that stamps the current `GIT_SHA` into a banner misses on every two or three commits by design. Once the same pattern recurs across distinct commits, the model can silence it.

A silence only stops duplicate investigations. It never changes what runs, what is cached, audits or proof. It is scoped to the target, its dependencies, its tools and its cause, and it expires on its own when any of them changes. A catastrophic break with the same fingerprint bypasses it. Every silence shows its reason and can be reversed with a stated reason.

## Reading cache health

The cache view lists the strict hit rate, catastrophic breaks in the last 24 hours, agent fixes and active silences, each with the revision it came from.
