# `@smthrs/effect-tanstack-db`

## 0.2.0 (unreleased)

### Fixed

- One storage failure while retiring a sent write no longer stops the outbox.
  The write keeps its answer, later writes are sent, and the stored copy is
  deleted once the storage works. A damaged counter, held index or order plan
  is rebuilt from the stored writes.
- `settled` fails with `OutboxWithdrawn` for a write another tab parked or took
  back. It used to succeed though nothing was sent. A write an older build's tab
  parked as `newer` returns to the queue.
- `Options.parked` handlers run in the background and can't stop the outbox
  from starting. A `handoff` that can't delete the queued write leaves it queued,
  as its `NotWithdrawn` says. It used to stay parked and settle as sent.
- An `awaitRow` predicate, `observeSync` callback or `onSyncCommit` that throws
  no longer refuses the write it observed. Observer failures are counted in
  `Collection.observerFailures`.
- `changes` and `rows` streams end with the scope of what they read.
- `isSynced` and `pendingWrites` count outbox writes, restored ones included.
- `Persistence.layer` falls back to memory when `coordinator` or `make` throws,
  and closes a database that opens after an interruption.
- Mutation renames chain, a rename to nowhere is refused, and the schema lock
  keeps earlier names until they are retired.

- Closing a journal before its first subscription releases pending cursor
  waits. A source that ends without a snapshot now fails preload.
- Persisted sync with an open database and a lock rejects missing or blank
  collection ids before writer election. Supply the same stable id in every
  program that shares the collection.
- Archive setup errors now identify `device_kept` and preserve the SQL cause.
  Rolled-back migrations and retirements no longer inflate `device_rows_kept`.

- Outbox claims check durable parking and completion. Late retries retain
  migrated payloads and newer schedules. Independent admissions can proceed
  while another row is being retried.
- The outbox can recover from a failed first queue read. Shutdown leaves
  unsent writes queued and lets requests already sent settle.
- Journal cursors advance after installation. A stopped stream interrupts
  pending submits, and writer shutdown waits for cleanup and storage.
- Device migrations preserve repeated archives and unrepresentable rows,
  repair row versions, and reject overlapping store families. Schema locks
  retain retired entries and guard against missing local history.

- A parked write is handed to its feature only while it is still the
  principal's. The outbox chose the parked writes once at start, so a
  principal change while one feature's `parked` callback was pending handed
  the previous principal's next write to the new one. Ownership is now asked
  again immediately before each callback; a write that is no longer the
  principal's stays parked for its owner.
- A live receipt belongs to the principal that queued its write. `admission`
  and `transact({ joinExisting: true })` looked a receipt up by mutation name
  and idempotency key alone, so a second principal reusing the key received
  the first one's receipt and its own mutation never ran. An unstamped
  receipt is read only by a principal that owns unstamped writes. The stamp
  in a write's metadata is read once, when `transact` starts.

- Interrupted device migrations roll back before the connection is reused.
  Resets and retirements warn whenever rows are set aside or dropped.
  The API reference includes pending writes, query publication, outbox holds
  and ordering, and stored collection discovery.

- A stored `parked:*` value that isn't a parked write, such as one cut short,
  no longer fails `Outbox.layer` as a defect: it is skipped, logged as
  `outbox parked write unreadable`, and never treated as a handoff tombstone.
  `Outbox.withdraw` and `Outbox.handoff` take the mutation's `name`, so one of
  two mutations queued under one idempotency key can be taken back; without a
  name such a key fails with the new `NotWithdrawn` reason `ambiguous` instead
  of taking back whichever write was queued first.

- Outbox payload migrations preserve dates, Temporal values and marker-shaped
  user objects instead of parking valid rows or losing their value types.

- A storage failure while `Outbox.layer` upgrades older builds' writes no longer
  lets the library send the writes it didn't reach with their old rows: each
  stays stored, unsent, until a later start upgrades or parks it.
- `LiveQuery.rows` coalesces pending notifications for slow consumers instead of
  accumulating repeated current snapshots. `LiveQuery.make` reports construction
  exceptions as `Collection.LoadFailed` with the original cause.
- Stored row encoding and decoding preserve own `__proto__` fields without changing object prototypes.

### Added

- `Migrations.registry({ generation })` lets a rollback prepare a device again,
  and `OutboxDeclaration.retiredPayloads` retires a payload.
- `LiveQuery.make(query, { getKey })` keys each result row itself, so a join's
  row keeps its source collection's key.
- `Persistence`: TanStack DB's SQLite persistence as an Effect service.
  `Persistence.layer({ open, make, coordinator })` takes the host's database,
  persistence and tab coordinator as arguments, and keeps rows in memory, with
  a `persistence unavailable` warning and the `persistence_unavailable`
  counter, when the database can't open. `Persistence.memory` persists
  nothing. `persistence_restore_ms` records each collection's restore.
- `Collection.persisted`: a local collection whose rows are kept on the device.
- `Collection.make(schema, options, { persist: { schemaVersion } })`: a synced
  collection that keeps its rows and resume state, restored before the network
  answers.
- `Collection.restored`: waits for the rows kept on the device, whatever the
  network does.
- `Outbox`: durable writes through `@tanstack/offline-transactions`.
  `transact` writes optimistic rows and returns a `Write` with `admitted` and
  `settled`; mutations fail with `Refused` or `Retry`; followers get
  `NotAdmitted`; `status` and `retryNow`; `Online.always()`; `lockLeader` over
  a lock service such as `@smthrs/platform-browser`'s `WebLock`. Records
  `outbox_attempts`, `outbox_refused`, `outbox_queued_ms`,
  `outbox_leader_changes` and an `outbox.send` span per send, linked to the
  span the write was made in.
- Peer dependencies: `@tanstack/db-sqlite-persistence-core` 0.4.11 (required)
  and `@tanstack/offline-transactions` 1.1.3 (optional).

## 0.1.0 (unreleased)

### Added

- `Collection.local`: an in-memory collection, scoped, its rows checked by an
  Effect `Schema`.
- `Collection.make`: the collection TanStack DB creates from a sync adapter's
  options, scoped and checked the same way.
- Reads as Effects (`toArray`, `get`, `isSynced`, `preload`) and changes as a
  `Stream` (`changes`).
- Mutations as Effects with typed errors: `insert`, `update` and `delete` fail
  with `MutationRefused`; a transaction's `persisted` fails with
  `TransactionFailed`.
- `LiveQuery.make`: a scoped live query whose result is a `Stream` (`rows`),
  with `changes`, `preload` and `setWindow`, which fails with `LoadFailed`.
- `Query`: TanStack DB's comparison, logic and null-check expressions and
  `caseWhen`, re-exported as pure data.

- Add `LiveQuery.Publication`, `LiveQuery.incremental`, and a per-query publication override. Incremental publication keeps ordered refills from retaining rows withdrawn by an access gate; window and preload receipts still await settlement. The default remains settled publication.

SQLite schema bootstrap uses the driver’s transactional batch when available, reducing cold-start autocommits and rolling back partial collection schema creation on failure.
