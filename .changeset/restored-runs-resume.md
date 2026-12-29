---
"@smthrs/engine-store": patch
---

A run restored with `DisasterRecovery.restoreAndFence` can be resumed after its process died inside an action that has no idempotency key. The fence now journals the release it performs, so `smthrs runs resume` can grant the retry. Before, the resume waited forever.
