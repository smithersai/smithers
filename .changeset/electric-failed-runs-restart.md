---
"@smthrs/effect-electric": minor
"@smthrs/effect-tanstack-db": minor
---

A shape whose device write or restore failed reports `Stopped`, and `reconnect` resumes it.

- A refused device write, a device that can't be read, and an update for a row the device never had used to end sync
  without an event, a log line or a count until the page reloaded. `reconnect` now restarts the shape, and live queries
  over it recover.
- `evict` removes the rows after an earlier device write failed. Every retry used to die with that first failure,
  leaving the rows readable.
- A collection read again after its scope closed no longer logs and counts a stop.
- `Collection.Options.aroundSync` in `@smthrs/effect-tanstack-db` wraps a collection's whole sync, so an adapter can
  restart a failed run without TanStack DB's `cleanup`, which ends every live query over the collection for good.
