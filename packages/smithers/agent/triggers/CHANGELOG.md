# @smthrs/triggers

## [Unreleased]

### Added

- `Webhook.SignatureConfig.timestamp` (`TimestampConfig`) binds a request to
  the clock: the verifier refuses one whose timestamp header is absent,
  unreadable, or further than `tolerance` from the `Clock`. With the headers
  now passed to `expected`, a `v0:{timestamp}:{body}` scheme can be verified
  and a captured request stops replaying. `Webhook.epochSeconds` is the default
  timestamp reader.
- The `0006_fire_newest_index` migration indexes the fire ledger newest first,
  the order `TriggerStore.history` reads it, so a fires page no longer sorts
  the whole ledger.
- `TriggerStore.history` reads the fire ledger newest first, filtered by
  trigger, run, or outcome and paged by cursor and limit, so a listing can show
  what a trigger did without joining the runtime's run table.
- `TriggerStore.inspect` reads the run or reservation and the buffered
  occurrence one trigger holds without expiring anything.
- `TriggerStore.heartbeat` and `lastHeartbeat`, backed by the
  `0003_heartbeat` migration, record which scheduler host last polled the
  store. `Scheduler.Options.host` names the host; `Scheduler.defaultHost` is
  `"local"`. A heartbeat the store cannot record is logged and the tick goes on.
- `DispatchReader`, the `@smthrs/control` read port served from a
  `TriggerStore`, so `Control.list` can answer `triggers` and `fires` from the
  store the scheduler writes: last fire, buffered occurrence, active run, the
  next five occurrences, and the newest heartbeat.
- `TriggerStore.pruneFires({ olderThan })` deletes settled ledger rows older
  than a cutoff and answers how many it removed, keeping the buffered
  occurrence and the row naming the active run. Nothing else in the store
  deletes from `flows_trigger_fires`, so a host that never prunes keeps one row
  per occurrence for as long as the database lives.
- `Scheduler.Options.fireRetention`, defaulting to thirty days
  (`Scheduler.defaultFireRetention`): a tick prunes settled fires older than
  that at most once an hour. The `0004_fire_run_index` migration indexes the
  ledger by run id.
- Daylight-saving tests cover `America/Los_Angeles` and `America/New_York`
  across both 2026 transitions: weekly Friday series (including one that
  crosses UTC midnight), a daily time in the spring-forward gap and in the
  fall-back repeat, an hourly series, and host-zone independence, each through
  `Cron` and through the scheduler over the SQL store.
- The scheduler traces `Scheduler.runOnce`, `Scheduler.processTrigger`, and
  `Scheduler.launch`, and records `smithers.triggers.fires` by outcome plus
  tick and launch duration histograms (`Scheduler.durationBoundaries`).

### Changed

- A schedule with no timezone is a UTC schedule on every host. It used to
  follow the host's zone, so two hosts sharing one store under different `TZ`
  values computed different instants for one occurrence, keyed it differently,
  and both launched it. Declare a timezone to keep a wall-clock schedule.
- `Scheduler.Ticked.watermark` is `number | undefined`. A first tick whose
  dispatch did not finish answers `undefined` instead of its own instant, so
  the next tick is a first tick again and retries the occurrence from what the
  store recorded; answering its own instant lost that occurrence.
- A row the store cannot decode is logged and no longer holds a tick's
  watermark. It used to hold `since` at one instant for every healthy trigger
  for as long as the row stayed corrupt.
- `Webhook.SignatureConfig.expected` receives a private copy of the request
  headers as a third argument.
- `Scheduler.layer` ticks on the flow engine's durable timers instead of a
  fiber it forked. It registers the `Scheduler.Tick` flow, whose rounds each
  run one `Scheduler.tick`, sleep for `pollInterval` on a durable clock, and
  hand off to the next round with the watermark in its payload, and it starts
  or joins that lineage under `Scheduler.tickExecutionId(host)`. The layer
  requires the host's `FlowRuntime`, `Digest` and `SecureRandom` beside the
  runner and the store; its `runOnce` runs one tick outside the lineage. A
  host that starts again under the same name joins the round it finds parked,
  and closing the scope cancels nothing. `@smthrs/plan` is a dependency.
- `RunnerService.isActive` is replaced by `inspect`, which answers a
  `RunState`. A run that failed, was cancelled, or is unknown to the runner is
  recorded as a `failed` fire naming that state; it used to be recorded as
  `completed`.
- A tick no longer waits for a launch. The claim is durable and the launch runs
  on its own fiber, so a plan parked awaiting approval no longer holds other
  triggers, and a boundary another trigger crosses meanwhile is claimed.
- The first poll after a restart dispatches the current occurrence even when
  the backlog exceeds `maxCatchUp` or the policy is `catchUp: "none"`.
- `DispatchReader.fires` reads only the ledger rows the requested page needs.

- `TriggerStore.list` answers `Listed` rows: the decode result for each row and
  the state that row holds. A row whose stored input cannot be decoded is
  isolated there, with its trigger id in the failure, rather than failing the
  whole listing, so one corrupt declaration no longer stops every healthy
  schedule in the store on every tick.
- A scheduler tick reads the listed row before it asks the store again. A
  trigger holding neither a run nor a buffered occurrence answers `activeRun`
  and `claimPending` by itself, which cost two write transactions per idle
  trigger per tick. `DispatchReader.list` takes each summary's held state from
  the same listing instead of inspecting per trigger.
- The guides, the claim-protocol concept, and the `Service` documentation say
  that a tick polls `list` rather than `listEnabled`, because a trigger
  disabled while a run was active still has to recover that occurrence, and
  that only claim, result, pending-state, and active-run methods fail with
  `unknown_trigger`: `get` answers `None` and `register` creates the row.

- Both trigger stores now apply one claim decision. The revision and enabled
  fences, the expired-reservation reclaim with its supersede predecessor
  lookup, the three resumable predicates, the cursor advance, and the lease
  recovery behind `activeRun` were written out once in SQL and again over maps;
  each store now gathers its snapshot, calls the shared decision, and applies
  the writes it answers.
- `test/TestTriggers` registration validates the declaration and serializes its
  input at the call boundary, the way SQL registration already did, so a
  declaration mutated after `register` returns cannot change what was stored
  and an unsatisfiable schedule is refused rather than accepted. Its `list` and
  `listEnabled` order by id, and every reading is an independent value that
  cannot be mutated back into stored state.
- The testing guide, the reference, the claim-protocol concept, and the README
  state what the in-memory store shares with the SQL store and where it stops:
  it holds one process's state, reports no `store` write failures, shows no
  contention between connections, and applies no migrations.

### Fixed

- Scheduler ticks skip paused boundaries even when a different trigger holds
  the shared watermark back. Migration `0007_resumed_at` records the latest
  resume separately from registration and fire history.
- Durable polls round fractional milliseconds up. The default freshness
  window now includes the extra waiting time of longer launch deadlines.
- A tick given `since` starts a never-fired trigger from its registration when
  that is later. A trigger registered after a `since` that a failing trigger or
  an outage had held back launched `catchUp: "all"` runs for boundaries before
  it existed.
- `Cron.parse` remembers the parsed fields of up to 1,024 expression and
  timezone pairs. Every parse built a fresh cron, so the compiled wall-clock
  search was rebuilt for every trigger on every tick.
- `SqlTriggerStore` and `TestTriggers` draw a reservation's attempt id from
  `SecureRandom` when the composition provides it, instead of always reading
  `globalThis.crypto.randomUUID()`, so a test can determine the id.
- The Lean differential suite for cron fails when `CI` is set and no oracle
  can be found or built. It used to skip, so CI could pass with zero
  differential cases.

- A scheduled launch refused before a run exists no longer lists its
  reservation token as a run id. Fire summaries also hide older reservation
  tokens, and invalid fire pagination cannot read the whole ledger (#4909).

- A buffered or re-armed occurrence whose retry fails outright (#4906). A
  start refused with any code other than `runner_timeout` or
  `runner_unavailable` now records `failed` on every launch path. A launch from
  the pending pointer used to re-arm the occurrence for every error, so it was
  launched again on every tick and its fire never recorded an outcome.
- A trigger that never fired kept its baseline only in process memory, so a
  restart across its first boundary lost that occurrence under every catch-up
  policy (#4908). `Registered.registeredAt`, the store clock at the id's first
  registration, is now the durable baseline until `lastFiredAt` exists; the
  `0005_registered_at` migration adds the column, and a row stored before it
  gains one when it is registered again.
- `buffer-one` left every occurrence a newer one replaced recorded `buffered`
  forever: listed as work still to run and never pruned (#4908). The store now
  records the dropped occurrence `skipped` in the same write, whether a buffer
  claim, an expired reservation, `restorePending`, or `setPending` replaced it,
  and `pruneFires` removes `buffered` and unsettled rows nothing holds.
- Daylight saving (#1930). `Cron` now searches wall-clock times and resolves
  each one in the trigger's zone. A time that spring forward skips fires once,
  at the instant it would have had on the old offset (a daily 02:30 fires at
  03:30 daylight time); `previousAtOrBefore` used to fail `unsatisfiable_cron`
  there, so the scheduler never launched the gap day. A time that fall back
  repeats fires once, at its first instant; the repeated instant used to match
  too and launch the day again under a second key. An expression whose hour
  field is every hour still fires in both passes. Milliseconds are zeroed in
  UTC; on a host whose own zone was repeating an hour, a matched occurrence
  used to come back an hour early.

### Removed

- `TriggerStore.takePending`. Nothing dispatched through it: the scheduler
  takes a buffered occurrence with `claimPending`, which applies the claim
  fences in the same transaction, and reads one without consuming it through
  `inspect`. A destructive read beside those was one more method every store
  had to implement and one more way to drop a buffered occurrence with no
  claim decision behind it.

## [1.0.0-rc.0] - 2026-09-01

### Added

- Added Effect Cron-backed declarations, overlap and bounded catch-up
  policies, durable CAS fire claims, a scoped scheduler, authority-free
  channels, and verified raw-byte webhooks.

### Changed

- A fire claim now carries `expectedRevision` and reads the overlap policy,
  `enabled`, and `revision` inside the claim transaction, so a caller holding a
  declaration snapshot from before an edit is refused with `revision_mismatch`
  or `trigger_disabled` instead of firing it.
- `TriggerStore.due(now)` is now `TriggerStore.listEnabled()`. The parameter was
  accepted and discarded; due-ness is a cron computation the scheduler performs
  against its own watermark.
- A webhook `credential` is required and is forwarded to `Channel.Verify` and to
  `Webhook.SignatureConfig.expected` on every request, so a signing secret is
  resolved through the host resolver rather than captured in a closure at
  declaration time. `expected` returns an Effect, so a resolution or HMAC
  failure is a typed `verification_failed` rather than a defect.
- `Webhook.ingest` copies `body`, `headers`, and `idempotencyKey` before
  verification, so verification, delivery fingerprinting, and decoding all read
  one private snapshot. It no longer registers the channel on every request;
  registration is `Webhook.register`.
- `Webhook.constantTimeEqual` iterates over the expected signature's length
  rather than the longer of the two inputs, so its work is fixed by the secret
  side of the comparison.
- Error codes gained `runner`, `invalid_options`, `trigger_disabled`, and
  `revision_mismatch`, and `TriggerError` gained `path`. A declaration failure
  names its offending field and summarizes the schema issue tree instead of
  carrying a five-kilobyte AST as its cause.
- `last_fired_at_ms` only ever moves forward, so an older run settling after a
  newer occurrence was skipped no longer replays settled work.
- Scope closure detaches run monitors instead of cancelling them: scheduled runs
  are durable and the next incarnation re-attaches to them.
- `Cron.occurrencesBetween` caps an unstated limit at `Cron.maxOccurrences` and
  refuses a limit that is not a non-negative safe integer.
- `Schedule.maxCatchUp` defaults to `0` and is bounded above by
  `Schedule.maxCatchUpLimit`. Every catch-up policy answers to it, `one`
  included.
- `TriggerStore.Claim` is a discriminated union: a claim that hands the caller
  work to launch carries a required `reservationId`, and a claim that only
  records a decision carries none.
- `TriggerStore.Service` gained `activeOccurrence(triggerId, runId)`, and
  `TriggerStore.reservationOccurrence` reads the occurrence out of a reservation
  id. A recovered run is settled against the occurrence it actually launched,
  which `lastFiredAt` cannot name once a later occurrence has been skipped or
  buffered past it.
- A supersede claim records the run it is displacing on the occurrence that
  displaced it, so a claimant that dies before it can cancel leaves the
  predecessor's run id behind for the next incarnation to find.
- The package documentation is colocated and hand-maintained.
  `packages/smithers/agent/triggers/README.md`, its `docs/` directory, and the
  JSDoc in `src/` own the contract. The `docs` and `docsFiles` targets in
  `PACKAGE.ts` expose them, and `apps/site/scripts/sync-api-docs.mjs` owns the
  site copy.

### Fixed

- A run held at Control's `accepted` status is no longer recorded as completed
  on the next poll, which had released the overlap guard for a run that had not
  started.
- A newly registered trigger no longer fires an arbitrarily stale past
  occurrence under `catchUp: "none"`; its first sight establishes the watermark.
- A launch reservation recovered from the store is no longer cleared on the
  following tick before its lease expires.
- The occurrence watermark advances only past occurrences this process finished
  dispatching, and a buffered occurrence taken from the row is re-armed when the
  claim or dispatch that followed it failed.
- `TriggerStore` failures no longer collapse into `store`: a typed refusal the
  store raised travels out unchanged, and every missing-row path in both the SQL
  store and the in-memory test layer fails with `unknown_trigger`.
- A parked plan is re-offered a bounded number of times rather than once a
  second for the life of the scope, and a scheduler poll interval must be finite
  and positive.
- A schema the migrator cannot apply arrives as a typed `store` failure instead
  of a defect that escapes a constructor whose signature promises
  `TriggerError`.
- A launch no longer resolves the wrong `started` handle. An inner binding
  shadowed the `Deferred` the launch awaits, so `Deferred.succeed` was handed the
  run id string: every scheduler tick that launched a run waited forever.
- A recovered launch reservation is re-read from the store on every tick rather
  than cached as live, so its lease can expire and re-arm the occurrence it
  holds instead of pinning the trigger until the process restarts.
- An expired reservation over an occurrence that was claimed but never launched
  re-arms that occurrence instead of leaving it with no outcome, no active run,
  and nothing pointing at it.
- `claimPending` clears the buffer only when the claim it made is not itself a
  buffer, so an occurrence the overlap policy re-buffers is no longer discarded.
- A supersede whose cancellation fails restores the run it displaced and queues
  the replacement occurrence, and it records the terminal result before it
  detaches the only monitor that could have written one.
- A launch whose `launched` result cannot be persisted is left to a later poll
  rather than recorded failed while its run is still executing.
- A terminal result carrying no run id no longer clears a newer run's active
  pointer.
- Coverage thresholds are 100 on all four metrics. The ratchet that stood at
  68/67/81/80 is what let every defect above ship untested.
- The CommonJS build no longer hands the migrator `{ default }` objects instead
  of migration Effects. esbuild compiles a default import of a sibling ESM
  module to `__toESM(require(...), 1).default`, which under Node interop is the
  whole exports object, so `require("@smthrs/triggers/SqlTriggerStore")` failed
  at the first migration. The migration modules export `triggers` and
  `reservationLease` by name, `migrations/index.ts` imports them by name, and
  the record is exported as `migrations` so a test can assert each entry has
  `pipe`.

### Removed

- `@smthrs/triggers/migrations/*` is no longer a public subpath. The intended
  entry point is `SqlTriggerStore.layer`, which applies both migrations in
  order.
