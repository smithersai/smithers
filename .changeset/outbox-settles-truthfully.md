---
"@smthrs/effect-tanstack-db": minor
---

`Outbox` keeps working through storage failures and never reports a write no server got as sent.

- A sent or refused write keeps its answer when the storage can't retire it. Before, one failure stopped every later
  send and admission until a restart.
- A tab whose write was parked or taken back by another tab fails `settled` with `OutboxWithdrawn`. Before, it succeeded.
- A write an older build's tab parked as `newer` returns to the queue and is sent (`outbox_carried` outcome `restored`).
- A damaged admission counter, held index or order plan is rebuilt from the stored writes.
- `Options.parked` handlers run in the background, so one that never answers no longer stops the outbox from starting.
- A `handoff` that can't delete the queued write leaves it queued, as `NotWithdrawn` says. Before, the write stayed
  parked and settled as sent.
