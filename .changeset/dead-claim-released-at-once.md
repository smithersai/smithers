---
"@smthrs/journal": patch
"@smthrs/run-store": patch
"@smthrs/engine-store": patch
---

A process killed between claiming a run and activating it no longer blocks that run for the whole lease. When a supplied probe proves the claimant gone from this host, its claim is released at once, by the rule that already applied to a dead owner. `Consensus.recover`, `Consensus.withPermit` and `RunStore.recoverClaim` accept `same-host-pid-dead` evidence about another pid inside the `heartbeatStaleAfter` window. Every other kind of evidence still waits it out.
