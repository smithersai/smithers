/**
 * A durable outbox for TanStack DB writes, through
 * `@tanstack/offline-transactions`, as an Effect service.
 *
 * A write is an offline transaction: its optimistic rows show at once, the
 * transaction is stored durably (IndexedDB in a browser) before anything is
 * sent, and the library sends it with its own backoff, one at a time in the
 * order written, across reloads and restarts. Each named mutation is an
 * Effect; this module turns its typed failures into the library's retry
 * decisions:
 *
 * - `Refused`: the server refused the write for good; it is never sent again
 *   and its optimistic rows roll back;
 * - `Retry`: the write didn't get through (the network, a 5xx, a 429, a
 *   deadline); the library sends it again after its backoff, 1 second
 *   doubling to 60, jittered, or at once on `retryNow` or the browser coming
 *   back online. With `held: true`, its row also retains a hold until settlement. When dependency keys are supplied,
 *   unrelated writes may pass while later writes sharing any dependency wait;
 * - a defect is never retried, and is logged.
 *
 * Only a program that leads the outbox, with durable storage, admits a write.
 * `transact` never takes the library's online-only path for followers; it
 * fails with `NotAdmitted` instead. Who leads is injected (`leader`); without
 * one, the library elects with its own Web Lock. Closing retains that election
 * until persistence already in flight has drained, and refuses later writes.
 *
 * `withdraw` takes back a write not sent yet, under the same lock a send
 * claims its write with, so a write is never both sent and taken back.
 *
 * The host supplies the library's entry point and storage as arguments
 * (`startOfflineExecutor`, `IndexedDBAdapter`), so this module imports and
 * runs anywhere Effect does.
 *
 * @since 0.2.0
 */

import type {
  LeaderElection,
  OfflineConfig,
  OfflineExecutor,
  OnlineDetector,
  StorageAdapter
} from "@tanstack/offline-transactions"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Metric from "effect/Metric"
import * as Option from "effect/Option"
import type * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import type * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as Tracer from "effect/Tracer"
import type { Collection } from "./Collection.ts"
import { errorName } from "./internal/errorName.ts"
import { type MutationRefused, TransactionFailed } from "./internal/model.ts"
import { type Assignment, storedCounter, storedNames, storedPlan } from "./internal/outboxRecords.ts"
import type { OutboxUpgrade } from "./Migrations.ts"

/**
 * The server refused a write for good: it is never sent again, and its
 * optimistic rows roll back. `status` is the HTTP status, when there was one.
 *
 * @category errors
 * @since 0.2.0
 */
export class Refused extends Data.TaggedError("Refused")<{ readonly status?: number }> {}

/**
 * A write didn't get through and is sent again after the backoff: `status` is
 * the HTTP status (5xx, 408, 429), or absent for the network or a deadline.
 * `held` retains a durable hold until settlement, reported through `Status.held`, and permits unrelated dependency
 * keys to pass it. Neither a hold nor a subsequent transient failure removes the write.
 *
 * @category errors
 * @since 0.2.0
 */
export class Retry extends Data.TaggedError("Retry")<{
  readonly status?: number
  readonly held?: boolean
}> {}

/**
 * The outbox didn't take a write, so nothing was stored or sent and its rows
 * rolled back:
 * - `follower`: this program no longer leads, including closing or leadership lost before persistence;
 * - `storage`: the outbox's storage failed to store it.
 *
 * @category errors
 * @since 0.2.0
 */
export class NotAdmitted extends Data.TaggedError("NotAdmitted")<{
  readonly reason: "follower" | "storage"
}> {}

/**
 * `withdraw` didn't take the write back, so nothing changed:
 * - `follower`: this program doesn't lead the outbox, so another program may
 *   be sending the write;
 * - `gone`: no stored write waiting to be sent has that idempotency key: it
 *   was sent or refused already, isn't stored yet (`admitted` hasn't
 *   succeeded), or was never made;
 * - `sending`: the write is being sent now, or was just sent or refused and is
 *   leaving the storage; it settles as usual;
 * - `storage`: reading or changing the outbox's storage failed; the write is
 *   sent as usual;
 * - `ambiguous`: writes of more than one mutation wait under that idempotency
 *   key and `withdraw` wasn't given the mutation's name, so it can't tell
 *   which one was meant; each is sent as usual.
 *
 * @category errors
 * @since 0.2.0
 */
export class NotWithdrawn extends Data.TaggedError("NotWithdrawn")<{
  readonly reason: "ambiguous" | "follower" | "gone" | "sending" | "storage"
}> {}

/**
 * A named mutation: sends the rows of one write. `idempotencyKey` is the same
 * on every attempt, so the server can tell a resend from a new write.
 *
 * @category models
 * @since 0.2.0
 */
export type Mutation<R> = (params: {
  readonly rows: ReadonlyArray<unknown>
  readonly idempotencyKey: string
}) => Effect.Effect<void, Refused | Retry, R>

/**
 * Who leads the outbox: the library's `LeaderElection`, such as its own
 * `WebLocksLeader`, or the host's tab leader.
 *
 * @category models
 * @since 0.2.0
 */
export type Leader = LeaderElection & {
  /** Serializes admission and recovery across contexts, independently of a stealable leadership lock. */
  readonly withAdmission?: <A>(action: () => Promise<A>) => Promise<A>
}

/**
 * Whether the network is there, and the signal to send now: the library's
 * `OnlineDetector`.
 *
 * @category models
 * @since 0.2.0
 */
export type Online = OnlineDetector

/**
 * What `layer` starts the outbox with.
 *
 * @category models
 * @since 0.2.0
 */
export interface Options<R> {
  /** The library's entry point: `startOfflineExecutor` from `@tanstack/offline-transactions`. */
  readonly start: (config: OfflineConfig) => OfflineExecutor
  /**
   * The collections writes may change, keyed by a name that never changes: a stored write names its collection by
   * this key, so a write queued by one version of a program is restored into the same collection by the next.
   */
  readonly collections: Readonly<Record<string, Collection<any, any, any>>>
  /** Where writes are stored: `new IndexedDBAdapter(...)` in a browser. */
  readonly storage: StorageAdapter & {
    /** Atomically persists the admission counter and its write. A failed batch persists neither row. */
    readonly setMany: (entries: ReadonlyArray<readonly [string, string]>) => Promise<void>
    /** Non-stealable exclusion shared by every context using this storage, held until the action settles. */
    readonly withLock: <A>(name: string, action: () => Promise<A>) => Promise<A>
  }
  /** Who leads. Defaults to the library's election: `WebLocksLeader` where Web Locks exist. */
  readonly leader?: Leader
  /** The network detector: the library's `WebOnlineDetector` in a browser, `Online.always()` elsewhere. */
  readonly online: Online
  readonly mutations: Readonly<Record<string, Mutation<R>>>
  /**
   * How writes cross builds: `Migrations.outbox(registry)`. Each write is stamped with its rows' versions, and before
   * the outbox loads the stored writes, each one an older build made is upgraded, or parked when it can't be.
   */
  readonly upgrade?: OutboxUpgrade | undefined
  /**
   * What takes a parked write of each mutation name, as its feature shows it Not sent. A handler that succeeds with
   * `true` took it, and the outbox deletes it; `false` leaves it parked. Each runs in the background once the outbox
   * has started, one write of a name after another, so a handler that never answers holds back only its own name's.
   */
  readonly parked?: Readonly<Record<string, (write: Parked) => Effect.Effect<boolean, never, R>>> | undefined
  /**
   * Who this program writes as, so a write is sent only as who queued it. Without it, every stored write is this
   * program's.
   */
  readonly principal?: Principal | undefined
  /** Stable dependency keys, derived from persisted payloads. Missing keys conservatively order against every write. */
  readonly orderingKeys?: Readonly<Record<string, (rows: ReadonlyArray<unknown>) => ReadonlyArray<string>>> | undefined
  /** Cross-context storage invalidations. Receivers reread storage; notifications never carry payloads or authority. */
  readonly changes?: {
    readonly publish: () => void
    readonly subscribe: (listener: () => void) => () => void
  } | undefined
}

/**
 * Who a program writes as, read synchronously each time the outbox asks:
 * - `now`: the principal this program writes as at this moment, such as the person whose data it opened; none when it
 *   writes as nobody yet;
 * - `ownsUnstamped`: whether the writes stored before writes were stamped, which name no principal, are `now`'s.
 *
 * Each write `transact` makes is stamped with `now`. The outbox loads, shows and sends only the stored writes that are
 * the principal's: stamped with `now`, or unstamped when `ownsUnstamped`. Every other write stays in the storage,
 * sealed: never loaded, parked, sent or deleted, logged as `outbox write sealed`. A write whose principal changed after
 * it was loaded, and before it was sent, is sealed the same way as it comes up to be sent (`attempts` counts it
 * `sealed`): its rows roll back, `settled` fails, and the storage keeps it.
 *
 * @category models
 * @since 0.3.0
 */
export interface Principal {
  readonly now: () => string | undefined
  readonly ownsUnstamped: () => boolean
}

/**
 * A write the outbox parked because this build can't send it as it was
 * meant: its id and mutation `name`, why (`Migrations.UpgradedWrite`'s
 * reasons), and its rows as stored, which no schema checked.
 *
 * @category models
 * @since 0.3.0
 */
export interface Parked {
  readonly id: string
  readonly name: string
  readonly reason: string
  readonly rows: ReadonlyArray<unknown>
}

/**
 * The outbox's state, as `status` reports it:
 * - `leader`: this program leads the outbox, so it admits and sends writes;
 * - `held`: at least one persisted, owned write is held, including on followers before any send;
 * - `failing`: the last send didn't get through, on the `network` or at the
 *   `server`; null once one does.
 *
 * @category models
 * @since 0.2.0
 */
export interface Status {
  readonly leader: boolean
  readonly held: boolean
  readonly failing: null | "network" | "server"
}

/**
 * A write the outbox took. Its rows show at once.
 *
 * @category models
 * @since 0.2.0
 */
export interface Write {
  readonly id: string
  /** Succeeds once the write is stored durably; fails with `NotAdmitted` if the storage refused it. */
  readonly admitted: Effect.Effect<void, NotAdmitted>
  /**
   * Succeeds once the mutation succeeded, here or in another program that leads, whether or not the storage then let
   * the sent write go; fails with `TransactionFailed` when the write rolled back. The cause of one taken back before
   * it was sent, by this program or another, is an error named `OutboxWithdrawn`.
   */
  readonly settled: Effect.Effect<void, TransactionFailed>
}

/**
 * The outbox.
 *
 * @category models
 * @since 0.2.0
 */
export interface Service {
  /** This program's live receipt for a key; restored writes are already durable and have no live receipt here. */
  readonly admission: (name: string, idempotencyKey: string) => Effect.Effect<Option.Option<Write>>
  /**
   * Writes through mutation `name`: `mutate` runs at once, synchronously, inside the write, so its inserts, updates
   * and deletes show as optimistic rows until the write settles. Fails with `NotAdmitted` when this program doesn't
   * lead the outbox, and with `mutate`'s `MutationRefused`, after rolling the write back, when a change is refused.
   * The current span, if any, is stored with the write, and every send links to it.
   */
  readonly transact: (
    name: string,
    ids: { readonly idempotencyKey: string; readonly joinExisting?: boolean },
    mutate: Effect.Effect<void, MutationRefused>
  ) => Effect.Effect<Write, NotAdmitted | MutationRefused>
  /** The outbox's state now, then each change. */
  readonly status: Stream.Stream<Status>
  /** Sends every waiting write now instead of waiting out its backoff. */
  readonly retryNow: Effect.Effect<void>
  /**
   * Takes back a write not sent yet, by its idempotency key: it is deleted from the storage, never sent, and its
   * optimistic rows roll back, whether it was made by this program or restored after a reload. Its rows are gone when
   * `withdraw` succeeds, and its `settled` fails with `TransactionFailed`, whose cause is an error named
   * `OutboxWithdrawn`. The check and the moment a send claims its write share one lock, so a write is never both sent
   * and taken back: one being sent fails with `NotWithdrawn` `sending` and settles as usual. Fails with `follower`
   * when this program doesn't lead, `gone` when no write waiting to be sent has the key, and `storage` when the
   * storage can't be read or deleted from. Each call is a span, `outbox.withdraw`, with `outcome`.
   *
   * `transact` keys a write on its mutation's name and its idempotency key together, so two mutations can share a
   * key. Pass the mutation's `name` to take back that one: only a write of that mutation matches. Without a name,
   * a key that writes of more than one mutation wait under fails with `ambiguous`, and none is taken back.
   */
  readonly withdraw: (idempotencyKey: string, name?: string) => Effect.Effect<void, NotWithdrawn>
  /**
   * Takes back a write not sent yet, as `withdraw` does, into a new durable home that `accept` writes, such as a
   * draft: before the write leaves the storage it is parked with reason `withdrawn`, which also keeps it from being
   * sent. `accept` runs next and must succeed only once its own copy is durable; its success deletes the parked write.
   * When `accept` fails or is interrupted, or the program stops first, the write stays parked, never sent, and
   * `Options.parked` takes it as the outbox next starts. Fails with `accept`'s error, or `NotWithdrawn` as `withdraw`
   * does: the write is queued as before and `accept` didn't run. `name` picks the mutation, as for `withdraw`.
   */
  readonly handoff: <E, R>(
    idempotencyKey: string,
    accept: Effect.Effect<void, E, R>,
    name?: string
  ) => Effect.Effect<void, E | NotWithdrawn, R>
  /** The writes parked now: ones an older build made that this build can't send as they were meant, and `handoff`s. */
  readonly parked: Effect.Effect<ReadonlyArray<Parked>>
  /** Deletes parked write `id`, logged as `outbox write discarded` with its name; one that isn't parked is no-op. */
  readonly discard: (id: string) => Effect.Effect<void>
}

/**
 * The outbox writes are made through.
 *
 * @category services
 * @since 0.2.0
 */
export class Outbox extends Context.Service<Outbox, Service>()("@smthrs/effect-tanstack-db/Outbox") {}

/**
 * Each send, by `name` and `outcome`: `sent`, `retry`, `held`, `refused` or `defect`; `sent_elsewhere`, a write this
 * program queued that another program sent and deleted while this one followed, settled here without sending it;
 * `withdrawn`, a write taken back or parked, by this program or another, settled without sending it; or `sealed`, a
 * write another principal queued
 * (`Options.principal`), never sent and kept in the storage.
 *
 * @category metrics
 * @since 0.2.0
 */
export const attempts = Metric.counter("outbox_attempts", {
  description: "Sends of outbox writes, by mutation name and outcome",
  incremental: true
})

/**
 * Writes the server refused, by `name` and `status`.
 *
 * @category metrics
 * @since 0.2.0
 */
export const refused = Metric.counter("outbox_refused", {
  description: "Outbox writes the server refused for good, by mutation name and status",
  incremental: true
})

/**
 * Milliseconds from a write to its mutation succeeding, by `name`.
 *
 * @category metrics
 * @since 0.2.0
 */
export const queuedMs = Metric.histogram("outbox_queued_ms", {
  description: "Milliseconds from an outbox write to its mutation succeeding",
  boundaries: Metric.exponentialBoundaries({ start: 50, factor: 2, count: 14 })
})

/**
 * Times this program became, or stopped being, the outbox's leader, by `leader`.
 *
 * @category metrics
 * @since 0.2.0
 */
export const leaderChanges = Metric.counter("outbox_leader_changes", {
  description: "Times this program took or lost the outbox's leadership",
  incremental: true
})

/**
 * Stored writes an older build made that this build upgraded (`outcome:
 * upgraded`) or parked (`outcome: parked`, with `reason`), and this build's
 * own that an older one had parked (`outcome: restored`), by `name`.
 *
 * @category metrics
 * @since 0.3.0
 */
export const carried = Metric.counter("outbox_carried", {
  description:
    "Stored outbox writes from another build, upgraded, parked or restored, by mutation name, outcome and reason",
  incremental: true
})

// The library's storage key for a write (`OutboxManager`).
const KEY_PREFIX = "tx:"
const HELD_INDEX = "outbox:held"
const ORDER_MIGRATION = "outbox:admission-migration"
const ADMISSION_COUNTER = "outbox:admission-counter"
// Writes taken back unsent, newest last. A missing row alone would tell another program its write was sent.
const WITHDRAWN_INDEX = "outbox:withdrawn"
const WITHDRAWN_KEPT = 256
// Where a parked write waits: the library never loads it.
const PARKED_PREFIX = "parked:"
// What stands for no parked write where the storage kept a parked copy it was told to delete. An older build reads it
// as damaged, which parks nothing either.
const UNPARKED = JSON.stringify({ unparked: true })

/** A parked write as stored: why, its mutation's name, and the write as the library stored it. */
interface StoredParked {
  readonly reason: string
  readonly name: string
  readonly write: string
}

/**
 * A parked write as far as it can be read: a value that isn't JSON, or lacks a field, is none. Storage is another
 * program's to damage, so a parked value this build can't read is left where it is and never stops the outbox.
 */
const readParked = (stored: string): StoredParked | undefined => {
  try {
    const parsed = JSON.parse(stored) as Partial<Record<keyof StoredParked, unknown>> | null
    return typeof parsed?.reason === "string" && typeof parsed.name === "string" && typeof parsed.write === "string"
      ? { reason: parsed.reason, name: parsed.name, write: parsed.write }
      : undefined
  } catch {
    return undefined
  }
}

/** A stored write's mutation name and rows, as far as they can be read. */
const readWrite = (stored: string): { readonly name: string; readonly rows: ReadonlyArray<unknown> } => {
  try {
    const parsed = JSON.parse(stored) as { readonly mutationFnName?: unknown; readonly mutations?: unknown }
    return {
      name: typeof parsed.mutationFnName === "string" ? parsed.mutationFnName : "unknown",
      rows: Array.isArray(parsed.mutations)
        ? parsed.mutations.map((mutation: { readonly modified?: unknown }) => mutation.modified)
        : []
    }
  } catch {
    return { name: "unknown", rows: [] }
  }
}

interface DeliveryRow {
  readonly id: string
  readonly mutationFnName: string
  readonly idempotencyKey: string
  readonly createdAt: string
  readonly outboxPhase?: string
  readonly lastError?: { readonly name?: string }
  metadata?: Partial<Metadata>
}

// An opaque row cannot supply ordering or status evidence. The upgrade pass
// still sees the original bytes when this principal owns unstamped rows.
const storedRow = (value: string): DeliveryRow | undefined => {
  try {
    const row = JSON.parse(value)
    return row !== null && typeof row === "object" && !Array.isArray(row) ? row : undefined
  } catch {
    return undefined
  }
}

const isParked = async (storage: StorageAdapter, id: string) => {
  const value = await storage.get(`${PARKED_PREFIX}${id}`)
  return value !== null && readParked(value) !== undefined
}

/**
 * Puts a write an older build parked as `newer` back in the queue when this
 * build can send it, under the write's lock. The parked copy blocks sending
 * until it is gone, so a crash in between only leaves the write parked.
 */
const restoreNewer = async (
  storage: StorageAdapter,
  principal: Principal | undefined,
  upgrade: OutboxUpgrade,
  id: string
): Promise<StoredParked | undefined> => {
  const key = `${PARKED_PREFIX}${id}`
  const value = await storage.get(key)
  const parked = value === null ? undefined : readParked(value)
  if (parked?.reason !== "newer" || !owns(principal, stampOf(parked.write))) return
  const upgraded = upgrade.write(parked.write)
  if (upgraded._tag === "Parked") return
  await storage.set(`${KEY_PREFIX}${id}`, upgraded._tag === "Upgraded" ? upgraded.value : parked.write)
  await storage.delete(key)
  return parked
}

const restoredNewer = (name: string) =>
  Effect.andThen(
    Metric.update(Metric.withAttributes(carried, { name, outcome: "restored", reason: "newer" }), 1),
    Effect.logInfo("outbox write restored").pipe(Effect.annotateLogs({ name, reason: "newer" }))
  )

/**
 * Upgrades every stored write an older build made, before the library loads
 * them: rewrites one it can bring forward, and moves one it can't to
 * `parked:<id>`. A write an older build parked as `newer` returns to the
 * queue when this build can send it. Each is logged and counted in `carried`;
 * a storage that fails leaves the write as it was, and the pass goes on to the
 * next one.
 */
const carry = (storage: Options<never>["storage"], principal: Principal | undefined, upgrade: OutboxUpgrade) => {
  const logged = <E>(effect: Effect.Effect<void, E>) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("outbox couldn't upgrade its writes").pipe(Effect.annotateLogs({ error: errorName(error) }))
      )
    )
  const one = (key: string) =>
    Effect.gen(function*() {
      const result = yield* Effect.tryPromise(() =>
        storage.withLock(key, async () => {
          const id = key.slice(KEY_PREFIX.length)
          if (await isParked(storage, id)) return
          const stored = await storage.get(key)
          if (stored === null || !owns(principal, stampOf(stored))) return
          // A receipt has no remaining payload work, even if its mutation no longer exists.
          if (storedRow(stored)?.outboxPhase !== undefined) {
            await storage.delete(key)
            return
          }
          const upgraded = upgrade.write(stored)
          if (upgraded._tag === "Current") return
          const { name } = readWrite(stored)
          if (upgraded._tag === "Upgraded") {
            await storage.set(key, upgraded.value)
          } else {
            const parked: StoredParked = { reason: upgraded.reason, name, write: stored }
            await storage.set(`${PARKED_PREFIX}${id}`, JSON.stringify(parked))
            if (owns(principal, stampOf(stored))) await storage.delete(key)
          }
          return { name, upgraded }
        })
      )
      if (!result) return
      const { name, upgraded } = result
      if (upgraded._tag === "Upgraded") {
        yield* Metric.update(Metric.withAttributes(carried, { name, outcome: "upgraded", reason: "none" }), 1)
        yield* Effect.logInfo("outbox write upgraded").pipe(Effect.annotateLogs({ name }))
        return
      }
      yield* Metric.update(Metric.withAttributes(carried, { name, outcome: "parked", reason: upgraded.reason }), 1)
      yield* Effect.logWarning("outbox write parked").pipe(
        Effect.annotateLogs({ name, reason: upgraded.reason, stage: "upgrade" })
      )
    })
  const restore = (id: string) =>
    Effect.gen(function*() {
      const parked = yield* Effect.tryPromise(() =>
        storage.withLock(`${KEY_PREFIX}${id}`, () => restoreNewer(storage, principal, upgrade, id))
      )
      if (parked) yield* restoredNewer(parked.name)
    })
  return logged(Effect.gen(function*() {
    const keys = yield* Effect.tryPromise(() => storage.keys())
    for (const key of keys.filter((key) => key.startsWith(KEY_PREFIX))) yield* logged(one(key))
    for (const key of keys.filter((key) => key.startsWith(PARKED_PREFIX))) {
      yield* logged(restore(key.slice(PARKED_PREFIX.length)))
    }
  })).pipe(Effect.withSpan("outbox.carry"))
}

// A parked write with the principal its stored write names (none: unstamped). The stamp outlives the enumeration, so
// ownership can be asked again at the moment the write is handed to a feature.
interface StampedParked {
  readonly stored: string
  readonly stamp: string | undefined
  readonly write: Parked
}

/**
 * The writes parked in `storage` that are `principal`'s, each with its stamp. A storage that fails reads as none, and
 * is logged. A parked value that can't be read is skipped, and logged as `outbox parked write unreadable` with its
 * `id`.
 */
const stampedParkedIn = (
  storage: StorageAdapter,
  principal: Principal | undefined
): Effect.Effect<ReadonlyArray<StampedParked>> =>
  Effect.gen(function*() {
    const keys = yield* Effect.tryPromise(() => storage.keys())
    const writes: Array<StampedParked> = []
    for (const key of keys.filter((key) => key.startsWith(PARKED_PREFIX))) {
      const stored = yield* Effect.tryPromise(() => storage.get(key))
      if (stored === null || stored === UNPARKED) continue
      const parked = readParked(stored)
      if (parked === undefined) {
        yield* Effect.logWarning("outbox parked write unreadable").pipe(
          Effect.annotateLogs({ id: key.slice(PARKED_PREFIX.length) })
        )
        continue
      }
      const stamp = stampOf(parked.write)
      if (!owns(principal, stamp)) continue
      writes.push({
        stored,
        stamp,
        write: {
          id: key.slice(PARKED_PREFIX.length),
          name: parked.name,
          reason: parked.reason,
          rows: readWrite(parked.write).rows
        }
      })
    }
    return writes
  }).pipe(Effect.catch((error) =>
    Effect.as(
      Effect.logWarning("outbox couldn't read its parked writes").pipe(
        Effect.annotateLogs({ error: errorName(error) })
      ),
      []
    )
  ))

/** The writes parked in `storage` that are `principal`'s. Fails and skips as `stampedParkedIn` does. */
const parkedIn = (storage: StorageAdapter, principal: Principal | undefined): Effect.Effect<ReadonlyArray<Parked>> =>
  Effect.map(
    stampedParkedIn(storage, principal),
    (writes) => writes.filter(({ stamp }) => owns(principal, stamp)).map(({ write }) => write)
  )

// The error names a mutation's failure becomes. Their messages are fixed, so the library's substring rules never read
// anything else, and `shouldRetry` decides on the name alone.
const RETRY = "OutboxRetry"
const HELD = "OutboxHeld"
const WITHDRAWN = "OutboxWithdrawn"

const thrown = (name: string, message: string): Error => Object.assign(new Error(message), { name })

// A write another principal queued, as it comes up to be sent: its mutation's `name`.
class Sealed extends Data.TaggedError("Sealed")<{ readonly name: string }> {}

// A write another program took back or parked before it was sent.
class Taken extends Data.TaggedError("Taken") {}

/**
 * What a write carries besides its rows: when it was made, the span it was made in, and the version of each payload
 * collection when the outbox carries writes across builds (`Options.upgrade`).
 */
interface Metadata {
  readonly admissionSequence: number
  readonly orderingKeys?: ReadonlyArray<string>
  readonly held?: boolean
  readonly queuedAt: number
  readonly trace?: { readonly traceId: string; readonly spanId: string }
  readonly versions?: Readonly<Record<string, number>>
  /** Who queued the write (`Options.principal`); absent on a write stored before writes were stamped. */
  readonly principal?: string
}

// The principal a stored write names in its metadata, or none: unstamped, or not a write the library stored.
const stampOf = (stored: string): string | undefined => {
  try {
    const principal = (JSON.parse(stored) as { readonly metadata?: { readonly principal?: unknown } }).metadata
      ?.principal
    return typeof principal === "string" ? principal : undefined
  } catch {
    return undefined
  }
}

// Whether a write stamped `stamp` (none: unstamped) is `principal`'s now. Without a principal, every write is.
const owns = (principal: Principal | undefined, stamp: string | undefined): boolean =>
  principal === undefined || (stamp === undefined ? principal.ownsUnstamped() : stamp === principal.now())

/**
 * Starts the outbox and waits until it has loaded the writes stored earlier,
 * restored their rows, and asked to lead. Each mutation runs with the services
 * of the fiber that builds the layer. Each send is a span, `outbox.send`, with
 * `name`, `attempt` and `outcome`, linked to the span the write was made in,
 * and is counted in `attempts`. The outbox stops when the layer closes.
 *
 * @category layers
 * @since 0.2.0
 */
export const layer = <R>(options: Options<R>): Layer.Layer<Outbox, never, R> =>
  Layer.effect(
    Outbox,
    Effect.gen(function*() {
      const context = yield* Effect.context<R>()
      const run = Effect.runSyncWith(context)
      const status = yield* SubscriptionRef.make<Status>({ leader: false, failing: null, held: false })
      const setStatus = (next: Partial<Status>) => run(SubscriptionRef.update(status, (now) => ({ ...now, ...next })))
      let closing = false
      const open = () => {
        if (closing) throw thrown("OutboxClosed", "The outbox is closing.")
      }

      // One permit for the moment a send claims its write and for `withdraw`, so a write is never both sent and
      // taken back.
      const permit = yield* Semaphore.make(1)
      const creating = yield* Semaphore.make(1)
      // The write this program's send claimed, held until the library is done with it. The library sends one write at
      // a time. A write sent or refused stays held until the library deletes it, so `withdraw` finds it held or gone.
      // A write to be sent again (`retry`) is released once the library has stored its next attempt, so `withdraw`
      // never deletes it under that store.
      let inFlight: { readonly id: string; readonly retry: boolean } | undefined
      // Writes `withdraw` took back that the library hasn't reached yet: when it does, the send settles them unsent.
      const withdrawn = new Set<string>()
      // Writes a `handoff` parked, until `discard` retires them or a failed `handoff` queues them again: never sent.
      const handedOff = new Set<string>()
      // Each write this program made, until it settles: `withdraw` waits for it, so its rows are gone when it returns.
      const live = new Map<string, Promise<void>>()
      // Writes that are over, by storage key, while the library retires their stored copies: whether a server answered.
      const over = new Map<string, boolean>()
      // The stored copies the storage failed to retire, until it does: never loaded, shown as held or sent again.
      const residue = new Map<string, boolean>()
      // The write `withdraw` is deleting, which must hear that the deletion failed.
      let takingBack: string | undefined

      // Admission is the storage write of the write's own key; whoever waits on a write learns of it here.
      const admissions = new Map<string, Deferred.Deferred<void, NotAdmitted>>()
      const admissionMetadata = new Map<string, Metadata>()
      // Allocate in order even for custom leaders without a fence. Index publication and retry storage
      // are independent of this queue.
      let allocating = Promise.resolve()
      const withAdmission = <A>(action: () => Promise<A>) => {
        const operation = allocating.then(() => options.leader?.withAdmission?.(action) ?? action())
        allocating = operation.then(() => undefined, () => undefined)
        return operation
      }
      const liveAdmissions = new Map<string, Write>()
      // Another principal's stored write is sealed: the library never sees it, so it never loads, sends or deletes it.
      const sealed = (key: string, stored: string | null) =>
        key.startsWith(KEY_PREFIX) && stored !== null && !owns(options.principal, stampOf(stored))
      const seal = (stored: string, stage: "load" | "send") =>
        run(
          Effect.logWarning("outbox write sealed").pipe(Effect.annotateLogs({ name: readWrite(stored).name, stage }))
        )
      // A recovery record is also a tombstone: even a crash before deleting the sendable copy cannot replay it.
      const ownKeys = async () => {
        // Replay must wait for the same recovery barrier as admission after a leadership transfer.
        await sequenceReady
        const keys = (await options.storage.keys()).filter((key) =>
          !key.startsWith("outbox:") && !residue.has(key) && (sequenceKnown || !key.startsWith(KEY_PREFIX))
        )
        // The library loads only writes at this build's versions: one the upgrade pass didn't reach stays stored
        // for a later start to carry.
        const upgrade = options.upgrade
        const parked = new Set(
          keys.filter((key) => key.startsWith(PARKED_PREFIX)).map((key) => key.slice(PARKED_PREFIX.length))
        )
        if (options.principal === undefined && upgrade === undefined && parked.size === 0) return keys
        const own: Array<string> = []
        for (const key of keys) {
          const id = key.slice(KEY_PREFIX.length)
          if (key.startsWith(KEY_PREFIX) && parked.has(id) && await isParked(options.storage, id)) continue
          const stored = key.startsWith(KEY_PREFIX) ? await options.storage.get(key) : null
          if (sealed(key, stored)) seal(stored!, "load")
          else if (
            stored === null || upgrade === undefined ||
            (storedRow(stored)?.outboxPhase === undefined && upgrade.write(stored)._tag === "Current")
          ) own.push(key)
        }
        return own
      }
      // The index contains keys only. Rows remain authoritative for ownership and hold state, including after a crash.
      const heldKeys = new Map<string, string | undefined>()
      const ownedHeld = new Set<string>()
      let indexDirty = false
      let heldPrincipal = options.principal?.now()
      let heldUnstamped = options.principal?.ownsUnstamped() ?? true
      let sequenceKnown = false
      let updating = Promise.resolve()
      const serialize = <A>(action: () => Promise<A>): Promise<A> => {
        const result = updating.then(action)
        updating = result.then(() => undefined, () => undefined)
        return result
      }
      // Row exclusion is supplied by storage.withLock. Track independent operations for shutdown and clear.
      const pendingRows = new Set<Promise<void>>()
      const track = (operation: Promise<void>) => {
        pendingRows.add(operation)
        const done = () => pendingRows.delete(operation)
        void operation.then(done, done)
        return operation
      }
      const drain = async () => {
        await Promise.allSettled([...pendingRows, allocating, updating])
      }
      const readStatus = (key: string, value: string | null) => {
        heldKeys.delete(key)
        ownedHeld.delete(key)
        if (!key.startsWith(KEY_PREFIX) || value === null || residue.has(key)) return
        const write = storedRow(value)
        if (write && !write.outboxPhase && (write.metadata?.held === true || write.lastError?.name === HELD)) {
          heldKeys.set(key, stampOf(value))
          if (!sealed(key, value)) ownedHeld.add(key)
        }
      }
      const reportHeld = () => {
        const principal = options.principal?.now()
        const unstamped = options.principal?.ownsUnstamped() ?? true
        if (principal !== heldPrincipal || unstamped !== heldUnstamped) {
          // Owner stamps are cached, but ownership can change in place without a storage notification.
          ownedHeld.clear()
          for (const [key, stamp] of heldKeys) if (owns(options.principal, stamp)) ownedHeld.add(key)
          heldPrincipal = principal
          heldUnstamped = unstamped
        }
        setStatus({ held: ownedHeld.size > 0 })
      }
      const statusError = (error: unknown, stage: "read" | "write" = "read") => {
        run(
          Effect.logWarning(stage === "write" ? "outbox couldn't write held index" : "outbox couldn't read held status")
            .pipe(
              Effect.annotateLogs({ stage, error: errorName(error) })
            )
        )
      }
      const orderError = (error: unknown) => {
        run(
          Effect.logWarning("outbox couldn't recover admission order").pipe(
            Effect.annotateLogs({ error: errorName(error) })
          )
        )
      }
      // A damaged support row is recomputed from the stored writes, which hold everything it said.
      const rebuilt = (row: "counter" | "held" | "order") => {
        run(Effect.logWarning("outbox support row rebuilt").pipe(Effect.annotateLogs({ row })))
      }
      // Remembers, or forgets, that a write was taken back unsent, for a program that still holds a copy of it.
      const noteWithdrawn = (id: string, taken: boolean) =>
        options.storage.withLock(WITHDRAWN_INDEX, async () => {
          const others = storedNames(await options.storage.get(WITHDRAWN_INDEX)).entries.filter((other) => other !== id)
          const ids = taken ? [...others, id].slice(-WITHDRAWN_KEPT) : others
          if (ids.length > 0) await options.storage.set(WITHDRAWN_INDEX, JSON.stringify(ids))
          else await options.storage.delete(WITHDRAWN_INDEX)
        })
      const indexedRow = async (key: string) => {
        const value = await options.storage.get(key)
        const parked = value !== null && await isParked(options.storage, key.slice(KEY_PREFIX.length))
        return [key, parked ? null : value] as const
      }
      const persistIndex = async () => {
        // A failed publication stays dirty until an existing storage or retry step can repair it.
        indexDirty = true
        return options.storage.withLock(HELD_INDEX, async () => {
          // A failed publication can overlap another tab's settlement or hold. Recheck every affected row before repair.
          const index = storedNames(await options.storage.get(HELD_INDEX))
          if (index.damaged) rebuilt("held")
          const keys = new Set<string>([...index.entries, ...heldKeys.keys()])
          const rows = await Promise.all([...keys].map(indexedRow))
          for (const [key, value] of rows) readStatus(key, value)
          reportHeld()
          if (heldKeys.size > 0) await options.storage.set(HELD_INDEX, JSON.stringify([...heldKeys.keys()]))
          else if (await options.storage.get(HELD_INDEX) !== null) await options.storage.delete(HELD_INDEX)
          indexDirty = false
        })
      }
      const reconcile = async (readOnly = false) => {
        // A durable plan makes a partially written migration resume with the same order after a crash.
        const apply = async (plan: ReadonlyArray<Assignment>) => {
          const pending: Array<Assignment> = []
          for (const item of plan) {
            await options.storage.withLock(item.key, async () => {
              const value = await options.storage.get(item.key)
              if (value === null || await isParked(options.storage, item.key.slice(KEY_PREFIX.length))) return
              if (sealed(item.key, value)) {
                pending.push(item)
                return
              }
              const row = storedRow(value)
              if (!row || row.outboxPhase !== undefined) return
              row.metadata = { ...row.metadata, admissionSequence: item.sequence }
              await options.storage.set(item.key, JSON.stringify(row))
            })
          }
          if (pending.length > 0) await options.storage.set(ORDER_MIGRATION, JSON.stringify(pending))
          else await options.storage.delete(ORDER_MIGRATION)
          return pending
        }
        const { damaged: planDamaged, entries: plan } = storedPlan(await options.storage.get(ORDER_MIGRATION))
        if (!readOnly && planDamaged) {
          rebuilt("order")
          await options.storage.delete(ORDER_MIGRATION)
        }
        const pending = !readOnly && plan.length > 0 ? await apply(plan) : plan
        const rows: Array<[string, string | null]> = []
        const keys = new Set(await options.storage.keys())
        for (const key of keys) {
          if (!key.startsWith(KEY_PREFIX)) continue
          const id = key.slice(KEY_PREFIX.length)
          if (keys.has(`${PARKED_PREFIX}${id}`) && await isParked(options.storage, id)) continue
          rows.push([key, await options.storage.get(key)])
        }
        // Opaque sealed entries remain byte-for-byte intact. Only readable owned writes need assignments.
        const owned = rows.flatMap(([key, value]) => {
          if (value === null || sealed(key, value)) return []
          const row = storedRow(value)
          return row && row.outboxPhase === undefined ? [{ key, row }] : []
        })
        const sequences = owned.map(({ row }) => row.metadata?.admissionSequence)
        const ambiguous = sequences.some((sequence) => !Number.isFinite(sequence)) ||
          new Set(sequences).size !== sequences.length
        if (!readOnly && ambiguous) {
          const order = (row: DeliveryRow): number =>
            row.metadata?.admissionSequence ?? new Date(row.createdAt).getTime()
          const held = (row: DeliveryRow): number => Number(row.metadata?.held === true || row.lastError?.name === HELD)
          // Equal timestamps or collided sequences cannot establish historical order. A held member precedes ambiguous peers.
          owned.sort((a, b) => order(a.row) - order(b.row) || held(b.row) - held(a.row) || a.key.localeCompare(b.key))
          const base = Math.max(0, ...owned.map(({ row }) => order(row) || 0))
          const assignments = owned.map(({ key }, index) => ({ key, sequence: base + index + 1 }))
          await options.storage.set(ORDER_MIGRATION, JSON.stringify([...pending, ...assignments]))
          await apply([...pending, ...assignments])
          for (let index = 0; index < rows.length; index++) {
            const [key, row] = rows[index]!
            if (row !== null && !sealed(key, row)) rows[index] = [key, await options.storage.get(key)]
          }
          run(
            Effect.logInfo("outbox admission order migrated").pipe(Effect.annotateLogs({ writes: assignments.length }))
          )
        }
        // Do not discard the last known status if storage cannot complete its snapshot.
        heldKeys.clear()
        ownedHeld.clear()
        for (const [key, value] of rows) readStatus(key, value)
        reportHeld()
        if (!readOnly) {
          // Recovery scans once under the admission lock. The counter never moves backward, even with sealed rows.
          const counter = storedCounter(await options.storage.get(ADMISSION_COUNTER))
          // A sequence is never below the time its write was queued, so the clock and the stored rows, sealed ones
          // included, cover every sequence a lost counter allowed.
          if (counter === undefined) rebuilt("counter")
          let maximum = counter ?? run(Clock.currentTimeMillis)
          for (const [, value] of rows) {
            if (value === null) continue
            const row = storedRow(value)
            if (!row) continue
            const prior = row.metadata?.admissionSequence ?? new Date(row.createdAt).getTime()
            if (Number.isFinite(prior)) maximum = Math.max(maximum, prior)
          }
          if (maximum !== counter) await options.storage.set(ADMISSION_COUNTER, String(maximum))
        }
        sequenceKnown = !readOnly || (!ambiguous && !planDamaged && plan.length === 0)
      }
      let invalidated = false
      let refreshing: Promise<void> | undefined
      let publishing = false
      const refreshHeld = (): Promise<void> => {
        invalidated = true
        return refreshing ??= serialize(async () => {
          invalidated = false
          // An incomplete index cannot revoke unpublished local membership. Rows decide whether each hold survives.
          const keys = new Set<string>([
            ...storedNames(await options.storage.get(HELD_INDEX)).entries,
            ...heldKeys.keys()
          ])
          const rows = await Promise.all([...keys].map(indexedRow))
          const indexed = new Set(storedNames(await options.storage.get(HELD_INDEX)).entries)
          heldKeys.clear()
          ownedHeld.clear()
          for (const [key, value] of rows) readStatus(key, value)
          if ([...heldKeys.keys()].some((key) => !indexed.has(key))) indexDirty = true
          reportHeld()
        }).catch(statusError).finally(() => {
          refreshing = undefined
          if (invalidated) void refreshHeld()
        })
      }
      const changed = () => {
        publishing = true
        try {
          options.changes?.publish()
        } catch (error) {
          indexDirty = true
          // Notifications are hints and cannot revoke a successful durable admission.
          run(
            Effect.logWarning("outbox couldn't publish its change").pipe(
              Effect.annotateLogs({ error: errorName(error) })
            )
          )
        } finally {
          publishing = false
        }
      }
      const updateHeld = async (key: string, value: string | null) => {
        const before = heldKeys.has(key)
        readStatus(key, value)
        reportHeld()
        if (before !== heldKeys.has(key)) indexDirty = true
        if (indexDirty) {
          try {
            await persistIndex()
            changed()
          } catch (error) {
            statusError(error, "write")
          }
        }
      }
      // Deletes a write's stored copy, whether it was sent, refused or taken back.
      const remove = (key: string, answered: boolean) =>
        options.storage.withLock(key, async () => {
          if (options.principal !== undefined && sealed(key, await options.storage.get(key))) return false
          // An older build's tab can park a write while this one sends it, and a failed `handoff` can leave `UNPARKED`.
          // A server answered, so nothing parked under its id is unsent.
          // Read first: a host can tell its other tabs of each deletion, so a send makes one.
          const parked = `${PARKED_PREFIX}${key.slice(KEY_PREFIX.length)}`
          if (answered && await options.storage.get(parked) !== null) await options.storage.delete(parked)
          await options.storage.delete(key)
          return true
        })
      // Retires again what the storage failed to, once an admission, a stored retry or `retryNow` finds it working.
      // Nothing waits for it: a row's lock can be held as long as a feature takes a parked write.
      const sweep = () => {
        for (const [key, answered] of residue) {
          void track(
            remove(key, answered).then(() => {
              residue.delete(key)
              changed()
            }).catch(() => undefined)
          )
        }
      }
      // Every admission awaits the executor's original initialization promise. Keep fallible replay
      // outside that promise so a failed first scan can be recovered without replacing the executor.
      let initializing = true
      const storage: StorageAdapter = {
        get: async (key) => {
          try {
            const stored = await options.storage.get(key)
            return sealed(key, stored) ? null : stored
          } catch (error) {
            // Without a row to mark as over, the library goes on to delete it.
            if (over.has(key)) return null
            throw error
          }
        },
        keys: () => initializing ? Promise.resolve([]) : ownKeys(),
        delete: (key) =>
          track((async () => {
            const answered = over.get(key) === true
            let removed = true
            try {
              removed = await remove(key, answered)
            } catch (error) {
              if (takingBack === key) throw error
              // The library stops every send and admission for good when it can't retire a write that is over. The
              // write keeps the answer it got, and the storage is tried again by a later step (`sweep`).
              residue.set(key, answered)
              run(
                Effect.logWarning("outbox couldn't retire a settled write").pipe(
                  Effect.annotateLogs({ error: errorName(error) })
                )
              )
            }
            over.delete(key)
            if (removed) await serialize(() => updateHeld(key, null))
          })()),
        clear: async () => {
          await drain()
          return serialize(async () => {
            for (const key of await options.storage.keys()) {
              await options.storage.withLock(key, () => options.storage.delete(key))
            }
            indexDirty = false
            heldKeys.clear()
            ownedHeld.clear()
            reportHeld()
            changed()
          })
        },
        set: (key, value) => {
          const id = key.slice(KEY_PREFIX.length)
          const admission = admissions.get(id)
          const persist = async () => {
            let persisted: string | null = value
            try {
              await options.storage.withLock(key, async () => {
                if (key.startsWith(KEY_PREFIX)) {
                  const write = JSON.parse(value)
                  if (admission !== undefined && admissionMetadata.has(id)) {
                    open()
                    if (options.leader !== undefined && !options.leader.isLeader()) {
                      throw thrown("OutboxNotLeader", "Leadership ended before admission.")
                    }
                    // The shared counter also fences queued callbacks from an earlier leadership term.
                    const maximum = storedCounter(await options.storage.get(ADMISSION_COUNTER))
                    if (maximum === undefined) {
                      // Recovery rebuilds it, after this admission lets the lock go.
                      sequenceKnown = false
                      void recover()
                      throw new Error("Invalid admission counter")
                    }
                    const sequence = Math.max(maximum + 1, write.metadata?.queuedAt ?? 0)
                    write.metadata = { ...write.metadata, admissionSequence: sequence }
                    Object.assign(admissionMetadata.get(id)!, { admissionSequence: sequence })
                    admissionMetadata.delete(id)
                    persisted = JSON.stringify(write)
                    await options.storage.setMany([[ADMISSION_COUNTER, String(sequence)], [key, persisted]])
                    return
                  }
                  // A predecessor's retry snapshot cannot revoke a successor's hold, ordering repair or settlement.
                  // Read and merge under the same cross-context lock as row replacement and deletion.
                  const current = await options.storage.get(key)
                  if (current === null) {
                    persisted = null
                    return
                  }
                  // A claim interrupted by shutdown never reached the provider. Its executor still
                  // requests a retry, but only issued calls may advance delivery after close.
                  if (closing && inFlight?.id !== id && write.outboxPhase === undefined) {
                    persisted = current
                    return
                  }
                  const prior = JSON.parse(current)
                  if (prior.outboxPhase !== undefined || sealed(key, current) || await isParked(options.storage, id)) {
                    persisted = current
                    return
                  }
                  // Only delivery fields belong to the executor snapshot. A different build may already
                  // have migrated the payload, renamed its mutation, or recorded a later attempt.
                  if (
                    write.lastError?.name === HELD || write.metadata?.held === true ||
                    prior.lastError?.name === HELD || prior.metadata?.held === true
                  ) {
                    prior.metadata = { ...prior.metadata, held: true }
                  }
                  if (write.outboxPhase !== undefined) {
                    value = JSON.stringify({ ...write, ...prior, outboxPhase: write.outboxPhase })
                  } else {
                    if ((write.retryCount ?? 0) > (prior.retryCount ?? 0)) {
                      prior.retryCount = write.retryCount
                      prior.nextAttemptAt = write.nextAttemptAt
                      prior.lastError = write.lastError
                    }
                    value = JSON.stringify(prior)
                  }
                }
                persisted = value
                await options.storage.set(key, value)
              })
            } catch (error) {
              // The marker only spares a crash from sending again: deleting the row is what retires the write.
              if (over.has(key)) return null
              if (admission) {
                run(
                  Deferred.fail(
                    admission,
                    new NotAdmitted({
                      reason: closing || options.leader !== undefined && !options.leader.isLeader()
                        ? "follower"
                        : "storage"
                    })
                  )
                )
              }
              throw error
            }
            if (inFlight?.retry === true && inFlight.id === id) inFlight = undefined
            if (admission) run(Deferred.succeed(admission, undefined))
            // Index publication has its own lock; never wait for it while holding the row lock.
            return persisted
          }
          const operation = key.startsWith(KEY_PREFIX) && admissionMetadata.has(id) ? withAdmission(persist) : persist()
          return track(operation.then((stored) => serialize(() => updateHeld(key, stored))).then(sweep))
        }
      }

      yield* Effect.acquireRelease(
        Effect.sync(() =>
          options.changes?.subscribe(() => {
            if (!publishing) void refreshHeld()
          })
        ),
        (unsubscribe) => Effect.sync(() => unsubscribe?.())
      )
      let sequenceReady = Promise.resolve()
      // The leader's recovery. Until it succeeds, admission refuses and replay sees none of the stored writes.
      const lead = () =>
        serialize(() =>
          withAdmission(async () => {
            await reconcile()
            try {
              await persistIndex()
              changed()
            } catch (error) {
              statusError(error, "write")
            }
          })
        ).catch(orderError)

      // Which send of each write this is, for its span; forgotten once the write settles.
      const sends = new Map<string, number>()
      const send = (name: string, mutation: Mutation<R>): OfflineConfig["mutationFns"][string] => (params) => {
        // Every write is made by `transact`, which stores its metadata.
        const { id, metadata } = params.transaction as unknown as { readonly id: string; readonly metadata: Metadata }
        const attempt = (sends.get(id) ?? 0) + 1
        sends.set(id, attempt)
        const trace = metadata.trace
        const outcome = (value: string): Effect.Effect<void> =>
          Effect.all([
            Effect.annotateCurrentSpan({ outcome: value }),
            Metric.update(Metric.withAttributes(attempts, { name, outcome: value }), 1)
          ], { discard: true })
        // A write is sent only while the storage holds it. One this program queued, then followed while another led,
        // may have been sent and deleted by the other: leading again, this program settles it without sending it twice.
        // A read failure offers no evidence that the write is still pending. Leave it to executor backoff.
        const stored = Effect.tryPromise({
          try: async () => {
            await sequenceReady
            if (!sequenceKnown) return "defer" as const
            const key = `${KEY_PREFIX}${id}`
            return options.storage.withLock(key, async () => {
              // A missing row was sent and deleted by another program, unless one took it back.
              const missing = async () =>
                storedNames(await options.storage.get(WITHDRAWN_INDEX)).entries.includes(id)
                  ? "taken" as const
                  : "sent_elsewhere" as const
              // Whether the write is parked for good. An older build's tab parks this build's writes as `newer`, and
              // this one can still send those, so they go back in the queue.
              const kept = async () => {
                if (!await isParked(options.storage, id)) return false
                const restored = options.upgrade === undefined
                  ? undefined
                  : await restoreNewer(options.storage, options.principal, options.upgrade, id)
                if (restored) run(restoredNewer(restored.name))
                return restored === undefined
              }
              let value: string | null
              try {
                if (await kept()) return "taken" as const
                value = await options.storage.get(key)
              } catch {
                // A retry update for a missing row rejects its live receipt. Confirm absence under
                // the lock, but never authorize a send from a second read after a failed claim.
                if (await kept()) return "taken" as const
                return await options.storage.get(key) !== null ? "defer" as const : await missing()
              }
              if (value === null) return await missing()
              if (sealed(key, value)) return "sealed" as const
              const row = storedRow(value)
              if (row?.outboxPhase !== undefined) return "sent_elsewhere" as const
              // A successor may have replaced this queued snapshot with another build's payload.
              const versions = row?.metadata?.versions ?? {}
              if (
                !row || row.id !== id || row.mutationFnName !== name || row.idempotencyKey !== params.idempotencyKey ||
                Object.keys(versions).length !== Object.keys(metadata.versions ?? {}).length ||
                Object.entries(versions).some(([key, version]) => metadata.versions?.[key] !== version) ||
                (options.upgrade !== undefined && options.upgrade.write(value)._tag !== "Current")
              ) return "defer" as const
              return "sent" as const
            })
          },
          catch: () => "defer" as const
        }).pipe(Effect.catch((state) => Effect.succeed(state)))
        const sending: Effect.Effect<void, Refused | Retry, R> = Effect.suspend(() =>
          mutation({
            rows: params.transaction.mutations.map((change) => change.modified),
            idempotencyKey: params.idempotencyKey
          })
        ).pipe(
          Effect.tap(() =>
            Effect.gen(function*() {
              yield* outcome("sent")
              yield* Metric.update(
                Metric.withAttributes(queuedMs, { name }),
                (yield* Clock.currentTimeMillis) - metadata.queuedAt
              )
            })
          ),
          // A refusal is final and logged; a write that will be sent again is logged on its first retry only, so a long
          // outage writes one line per write, while `attempts` counts every send.
          Effect.tapError((error): Effect.Effect<void> => {
            const status = String(error.status ?? "none")
            return error._tag === "Refused"
              ? Effect.all([
                outcome("refused"),
                Metric.update(Metric.withAttributes(refused, { name, status }), 1),
                Effect.logWarning("outbox write refused").pipe(
                  Effect.annotateLogs({ name, status, outcome: "refused" })
                )
              ], { discard: true })
              : Effect.andThen(
                outcome(error.held ? "held" : "retry"),
                attempt === 1
                  ? Effect.logWarning("outbox write retrying").pipe(
                    Effect.annotateLogs({ name, status, outcome: error.held ? "held" : "retry" })
                  )
                  : Effect.void
              )
          }),
          Effect.tapDefect((defect) =>
            Effect.all([
              outcome("defect"),
              Effect.logError("outbox write failed").pipe(
                Effect.annotateLogs({ name, outcome: "defect", "error.type": errorName(defect) })
              )
            ])
          )
        )
        // Under the permit, so `withdraw` sees this write either taken back, and it settles here unsent, or in flight.
        // A write queued by another principal than this program's now is never sent: it is sealed.
        const claim = permit.withPermit(Effect.gen(function*() {
          if (withdrawn.delete(id) || handedOff.has(id)) return "withdrawn" as const
          const state = yield* stored
          if (state !== "sent") return state
          if (closing) return "defer" as const
          if (!owns(options.principal, metadata.principal)) return "sealed" as const
          inFlight = { id, retry: false }
          return "sent" as const
        }))
        // Succeeds with whether the write reached a server, which clears `failing`: one `withdraw` took back here never
        // did, and its waiter has heard. One another program took back fails, so its waiter hears it wasn't sent. A
        // sealed one fails, so its rows roll back; the library's delete leaves it in the storage, which is another's.
        type Delivery = Effect.Effect<boolean | "defer", Refused | Retry | Sealed | Taken, R>
        const program = Effect.flatMap(claim, (claimed): Delivery =>
          claimed === "sent"
            ? Effect.as(sending, true)
            : claimed === "defer"
            ? Effect.as(outcome("deferred"), "defer" as const)
            : claimed === "sealed"
            ? Effect.andThen(
              outcome("sealed"),
              Effect.andThen(
                Effect.logWarning("outbox write sealed").pipe(Effect.annotateLogs({ name, stage: "send" })),
                Effect.fail(new Sealed({ name }))
              )
            )
            : claimed === "taken"
            ? Effect.andThen(outcome("withdrawn"), Effect.fail(new Taken()))
            : Effect.as(outcome(claimed), claimed === "sent_elsewhere")).pipe(
            Effect.withSpan("outbox.send", {
              attributes: { name, attempt },
              ...(trace ? { links: [{ span: Tracer.externalSpan(trace), attributes: {} }] } : {})
            })
          )
        return Effect.runPromiseExitWith(context)(program).then((exit) => {
          if (Exit.isSuccess(exit)) {
            if (exit.value === "defer") throw thrown(RETRY, "The pending write could not be confirmed.")
            sends.delete(id)
            over.set(`${KEY_PREFIX}${id}`, exit.value)
            if (exit.value) {
              setStatus({ failing: null })
            }
            return
          }
          const error = Cause.findErrorOption(exit.cause)
          if (Option.isSome(error) && error.value._tag === "Retry") {
            // Free to withdraw again once the library has stored its next attempt.
            if (error.value.held) {
              Object.assign(metadata, { held: true })
            }
            inFlight = { id, retry: true }
            setStatus({ failing: error.value.held ? null : error.value.status === undefined ? "network" : "server" })
            throw thrown(error.value.held ? HELD : RETRY, "The write didn't get through; it is sent again.")
          }
          sends.delete(id)
          const tag = Option.isSome(error) ? error.value._tag : "Defect"
          over.set(`${KEY_PREFIX}${id}`, tag === "Refused" || tag === "Defect")
          if (tag === "Taken") throw thrown(WITHDRAWN, "Another program took the write back before it was sent.")
          setStatus({ failing: null })
          throw tag === "Sealed"
            ? thrown("OutboxSealed", "Another principal queued the write; it is never sent as this one.")
            : tag === "Refused"
            ? thrown("OutboxRefused", "The server refused the write.")
            : thrown("OutboxDefect", "The write failed with a defect.")
        })
      }

      // The writes an older build stored are brought forward, or parked, before the library loads any.
      if (options.upgrade !== undefined) {
        // Payload recovery must be able to park unreadable rows before ordering recovery gates replay.
        yield* carry(options.storage, options.principal, options.upgrade)
      }
      // A follower can open while another context's admission is paused. Only the leader mutates ordering.
      sequenceReady = serialize(() =>
        options.leader?.isLeader()
          ? withAdmission(() => reconcile()).catch(orderError)
          : reconcile(true)
      ).catch(statusError)
      yield* Effect.promise(() => sequenceReady)

      const executor = yield* Effect.acquireRelease(
        Effect.sync(() =>
          options.start({
            collections: Object.fromEntries(
              Object.entries(options.collections).map(([key, collection]) => [key, collection.tanstack])
            ),
            storage,
            ...(options.leader ? { leaderElection: options.leader } : {}),
            // Draining an admission can make it runnable before disposal releases the election.
            // Stop starting sends at scope close, while issued calls can still settle.
            onlineDetector: {
              isOnline: () => !closing && options.online.isOnline(),
              subscribe: (listener) => options.online.subscribe(listener),
              notifyOnline: () => options.online.notifyOnline(),
              dispose: () => options.online.dispose()
            },
            mutationFns: Object.fromEntries(
              Object.entries(options.mutations).map(([name, mutation]) => [name, send(name, mutation)])
            ),
            // Only a mutation's `Retry` is sent again: the library's own rules (an `AbortError`, a message with "400")
            // never see another error.
            shouldRetry: (error) => error.name === RETRY || error.name === HELD,
            retryScheduling: {
              // Earlier builds did not stamp dependency keys. Their persisted payload still defines the dependency.
              compare: (left, right) =>
                (left.metadata?.admissionSequence ?? left.createdAt.getTime()) -
                (right.metadata?.admissionSequence ?? right.createdAt.getTime()),
              keys: (transaction) =>
                transaction.metadata?.orderingKeys ??
                  options.orderingKeys?.[transaction.mutationFnName]?.(
                    transaction.mutations.map((change) => change.modified)
                  ),
              bypass: (transaction) => transaction.metadata?.held === true || transaction.lastError?.name === HELD
            },
            onLeadershipChange: (leader) => {
              if (leader && !closing) {
                sequenceKnown = false
                // A follower may have waited while newer writes were admitted. Reconcile before its first admission.
                sequenceReady = lead()
              }
              // Subscribers can admit immediately. Publish only after their recovery barrier names this leadership.
              setStatus({ leader })
              run(Metric.update(Metric.withAttributes(leaderChanges, { leader: String(leader) }), 1))
            }
          })
        ),
        (executor) =>
          Effect.gen(function*() {
            // Without a separate admission fence, keep the election through persistence already running; a new
            // executor cannot allocate from a counter this one might still overwrite. A fenced custom election can
            // close immediately: its admission lock survives independently until persistence actually completes.
            // Later admissions refuse before touching the counter. Settlement remains available: the executor
            // deliberately persists a successful response that outlives disposal, preventing a later replay.
            closing = true
            if (options.leader?.withAdmission === undefined) yield* Effect.promise(drain)
            executor.dispose()
          })
      )
      yield* Effect.tryPromise(async () => {
        await executor.waitForInit()
        initializing = false
        if (executor.isOfflineEnabled) await executor.reloadPendingTransactions()
      }).pipe(
        Effect.catch((error) => {
          sequenceKnown = false
          return Effect.logWarning("outbox couldn't load its writes").pipe(
            Effect.annotateLogs({ error: errorName(error) })
          )
        })
      )

      // A failed recovery is repeated by the next write or `retryNow` while this program leads. Its stored writes then
      // load before any later admission, which takes a later sequence.
      let recovering: Promise<void> | undefined
      const recover = (): Promise<void> => {
        if (recovering === undefined && !sequenceKnown && !closing && executor.isOfflineEnabled) {
          recovering = (sequenceReady = lead()).then(async () => {
            if (!sequenceKnown) return
            try {
              await executor.reloadPendingTransactions()
            } catch (error) {
              sequenceKnown = false
              orderError(error)
            }
          }).finally(() => {
            recovering = undefined
          })
        }
        return recovering ?? Promise.resolve()
      }

      // A live receipt belongs to the principal that queued its write: the key names the stamp (none: unstamped), so
      // two principals reusing one idempotency key hold two receipts and neither reads the other's.
      const receiptKey = (name: string, idempotencyKey: string, stamp: string | undefined): string =>
        JSON.stringify([name, idempotencyKey, stamp ?? null])
      // The receipt that is the principal's now: the one stamped with it, else an unstamped one it owns.
      const receipt = (name: string, idempotencyKey: string): Write | undefined => {
        const now = options.principal?.now()
        const stamped = now === undefined ? undefined : liveAdmissions.get(receiptKey(name, idempotencyKey, now))
        if (stamped !== undefined || !owns(options.principal, undefined)) return stamped
        return liveAdmissions.get(receiptKey(name, idempotencyKey, undefined))
      }

      const transact: Service["transact"] = (name, { idempotencyKey, joinExisting }, mutate) =>
        Effect.gen(function*() {
          // Who the write is queued by, read once: the receipt it joins or leaves, and the stamp in its metadata, name
          // the same principal even when the program's principal changes while admission waits.
          const stamp = options.principal?.now()
          const key = receiptKey(name, idempotencyKey, stamp)
          const existing = receipt(name, idempotencyKey)
          if (joinExisting && existing !== undefined) return existing
          // A follower would get the library's online-only transaction, with no storage and no retry: refuse instead.
          if (closing || !executor.isOfflineEnabled) return yield* new NotAdmitted({ reason: "follower" })
          const services = yield* Effect.context<never>()
          const span = yield* Effect.option(Effect.currentSpan)
          yield* Effect.promise(() => sequenceReady)
          yield* Effect.promise(recover)
          if (!sequenceKnown) return yield* new NotAdmitted({ reason: "storage" })
          if (closing || !executor.isOfflineEnabled) return yield* new NotAdmitted({ reason: "follower" })
          const queuedAt = yield* Clock.currentTimeMillis
          const metadata: Metadata = {
            admissionSequence: 0,
            queuedAt,
            ...(Option.isSome(span) ? { trace: { traceId: span.value.traceId, spanId: span.value.spanId } } : {}),
            ...(options.upgrade === undefined ? {} : { versions: options.upgrade.stamp }),
            ...(stamp === undefined ? {} : { principal: stamp })
          }
          const offline = executor.createOfflineTransaction({
            mutationFnName: name,
            idempotencyKey,
            autoCommit: false,
            metadata
          })
          // The library calls `mutate` synchronously, inside the transaction, so its writes join it.
          const changed: { exit: Exit.Exit<void, MutationRefused> } = { exit: Exit.void }
          const transaction = offline.mutate(() => {
            changed.exit = Effect.runSyncExitWith(services)(mutate)
          })
          if (Exit.isFailure(changed.exit)) {
            offline.rollback()
            return yield* Effect.failCause(changed.exit.cause)
          }
          try {
            const ordering = options.orderingKeys?.[name]
            if (ordering !== undefined) {
              Object.assign(metadata, {
                orderingKeys: ordering(transaction.mutations.map((change) => change.modified))
              })
            }
          } catch (error) {
            // A selector defect cannot leave optimistic rows for a write that was never committed.
            offline.rollback()
            return yield* Effect.die(error)
          }
          const admission = yield* Deferred.make<void, NotAdmitted>()
          admissions.set(transaction.id, admission)
          admissionMetadata.set(transaction.id, metadata)
          live.set(
            transaction.id,
            transaction.isPersisted.promise.then(() => undefined, () => undefined).finally(() =>
              live.delete(transaction.id)
            )
          )
          const write = {
            id: transaction.id,
            admitted: Deferred.await(admission),
            settled: Effect.tryPromise({
              try: () => transaction.isPersisted.promise,
              catch: (cause) => new TransactionFailed({ cause })
            }).pipe(Effect.asVoid)
          } satisfies Write
          liveAdmissions.set(key, write)
          // Admitted, the write settles through the executor; refused by the storage, it rolls back before that.
          void offline.commit().catch(() => undefined)
          void transaction.isPersisted.promise.then(
            () => run(Deferred.succeed(admission, undefined)),
            () =>
              run(Deferred.fail(
                admission,
                new NotAdmitted({
                  reason: executor.isOfflineEnabled ? "storage" : "follower"
                })
              ))
          ).finally(() => {
            admissions.delete(transaction.id)
            admissionMetadata.delete(transaction.id)
            if (liveAdmissions.get(key)?.id === transaction.id) liveAdmissions.delete(key)
          })
          return write
        }).pipe(Semaphore.withPermits(creating, 1))

      const notWithdrawn = (reason: NotWithdrawn["reason"]) => new NotWithdrawn({ reason })
      // Queues a parked write again when the storage kept its queued copy, so a failed `handoff` changes nothing.
      // False when it stays parked: the queued copy is gone after all, or the storage takes no change.
      const unpark = (id: string) =>
        options.storage.withLock(`${KEY_PREFIX}${id}`, async () => {
          if (await options.storage.get(`${KEY_PREFIX}${id}`) === null) return false
          const key = `${PARKED_PREFIX}${id}`
          await options.storage.delete(key).catch(() => options.storage.set(key, UNPARKED))
          handedOff.delete(id)
          return true
        }).catch(() => false)
      const takeBack = (idempotencyKey: string, name: string | undefined, retain = false) =>
        permit.withPermit(Effect.uninterruptible(Effect.gen(function*() {
          // A follower's view of the storage is no lock: the leader may be sending the write.
          if (!executor.isOfflineEnabled) return yield* notWithdrawn("follower")
          const writes = yield* Effect.tryPromise({
            try: () => executor.peekOutbox(),
            catch: () => notWithdrawn("storage")
          })
          // `transact` keys a write on its mutation's name and its idempotency key, so the key alone can name two.
          const matching = writes.filter((entry) =>
            entry.idempotencyKey === idempotencyKey && (name === undefined || entry.mutationFnName === name)
          )
          const write = matching[0]
          if (write === undefined) return yield* notWithdrawn("gone")
          if (matching.some((entry) => entry.mutationFnName !== write.mutationFnName)) {
            return yield* notWithdrawn("ambiguous")
          }
          // A write with an `outboxPhase` was sent or refused, and only its deletion is left.
          if (write.outboxPhase !== undefined || inFlight?.id === write.id) return yield* notWithdrawn("sending")
          if (retain) {
            const key = `${KEY_PREFIX}${write.id}`
            const reason = yield* Effect.tryPromise({
              try: () =>
                options.storage.withLock(key, async () => {
                  if (await isParked(options.storage, write.id)) return "gone" as const
                  const stored = await options.storage.get(key)
                  if (stored === null || sealed(key, stored)) return "gone" as const
                  const row = storedRow(stored)
                  if (row?.outboxPhase !== undefined) return "sending" as const
                  if (row?.mutationFnName !== write.mutationFnName || row.idempotencyKey !== idempotencyKey) {
                    return "gone" as const
                  }
                  const parked: StoredParked = { reason: "withdrawn", name: write.mutationFnName, write: stored }
                  await options.storage.set(`${PARKED_PREFIX}${write.id}`, JSON.stringify(parked))
                  return undefined
                }),
              catch: () => notWithdrawn("storage")
            })
            if (reason !== undefined) return yield* notWithdrawn(reason)
            handedOff.add(write.id)
          }
          // Another program can hold a copy of a write that wasn't made here, and must hear it wasn't sent.
          const elsewhere = !live.has(write.id)
          yield* Effect.tryPromise({
            try: async () => {
              // A handed-off write is noted once its feature has it: until then the parked copy says so.
              const note = elsewhere && !retain
              if (note) await noteWithdrawn(write.id, true)
              takingBack = `${KEY_PREFIX}${write.id}`
              try {
                await executor.removeFromOutbox(write.id)
                return
              } catch (error) {
                // Still queued, so it is sent as usual.
                if (note) await noteWithdrawn(write.id, false)
                if (!retain || await unpark(write.id)) throw error
              } finally {
                takingBack = undefined
              }
              // Parked for good, so a stored copy that stays can't be sent.
              await executor.removeFromOutbox(write.id)
            },
            catch: () => notWithdrawn("storage")
          })
          withdrawn.add(write.id)
          // Rejects the waiter of a write made here, whose transaction rolls its rows back, or rolls back a restored
          // write's rows at once.
          executor.rejectTransaction(write.id, thrown(WITHDRAWN, "The write was withdrawn before it was sent."))
          return { ...write, elsewhere }
        }))).pipe(
          Effect.tap((write) => Effect.promise(() => live.get(write.id) ?? Promise.resolve())),
          Effect.tap((write) =>
            Effect.all([
              Effect.annotateCurrentSpan({ outcome: "withdrawn" }),
              Effect.logInfo("outbox write withdrawn").pipe(Effect.annotateLogs({ name: write.mutationFnName }))
            ], { discard: true })
          ),
          Effect.tapError(({ reason }) =>
            Effect.all([
              Effect.annotateCurrentSpan({ outcome: reason }),
              (reason === "storage" ? Effect.logWarning : Effect.logDebug)("outbox write not withdrawn").pipe(
                Effect.annotateLogs({ reason })
              )
            ], { discard: true })
          ),
          Effect.withSpan("outbox.withdraw")
        )

      // Carry, handoff, recovery and discard all use the transaction lock. No stale scan can deliver a
      // retired record, and a failed residual deletion leaves the recovery record in place.
      const retire = (id: string, elsewhere: boolean, offer?: StampedParked) =>
        Effect.gen(function*() {
          const key = `${PARKED_PREFIX}${id}`
          const tx = `${KEY_PREFIX}${id}`
          const result = yield* Effect.tryPromise((signal) =>
            options.storage.withLock(tx, async () => {
              const stored = await options.storage.get(key)
              if (stored === null || (offer && stored !== offer.stored)) return
              const parked = readParked(stored)
              if (!parked || !owns(options.principal, stampOf(parked.write))) return
              const residual = await options.storage.get(tx)
              if (residual !== null) {
                if (sealed(tx, residual) || !owns(options.principal, stampOf(parked.write))) return
                await options.storage.delete(tx)
              }
              if (offer) {
                const take = options.parked?.[parked.name]
                if (!owns(options.principal, offer.stamp) || signal.aborted) return
                if (!take || !(await Effect.runPromiseWith(context)(take(offer.write), { signal }))) {
                  return { parked, discarded: false }
                }
                if (await options.storage.get(key) !== stored) return
              }
              if (!owns(options.principal, stampOf(parked.write))) return
              if (elsewhere) await noteWithdrawn(id, true)
              await options.storage.delete(key)
              handedOff.delete(id)
              return { parked, discarded: true }
            })
          )
          if (!result) return
          yield* Effect.promise(() => serialize(() => updateHeld(tx, null)))
          const { name, reason } = result.parked
          if (result.discarded) {
            yield* Effect.logInfo("outbox write discarded").pipe(Effect.annotateLogs({ name }))
          } else {
            yield* Effect.logWarning("outbox write parked").pipe(Effect.annotateLogs({ name, reason, stage: "load" }))
          }
        }).pipe(Effect.catch((error) =>
          Effect.logWarning("outbox couldn't discard a parked write").pipe(
            Effect.annotateLogs({ error: errorName(error) })
          )
        ))
      const discard: Service["discard"] = (id) => retire(id, true)

      const offers = new Map<string, Array<StampedParked>>()
      for (const offer of yield* stampedParkedIn(options.storage, options.principal)) {
        const { name, reason } = offer.write
        if (options.parked?.[name]) offers.set(name, [...offers.get(name) ?? [], offer])
        else yield* Effect.logWarning("outbox write parked").pipe(Effect.annotateLogs({ name, reason, stage: "load" }))
      }
      // A feature takes its writes in turn, beside the others and in the background: one that never answers holds back
      // only its own, never the outbox.
      yield* Effect.forEach(
        offers.values(),
        (own) => Effect.forEach(own, (offer) => retire(offer.write.id, true, offer), { discard: true }),
        { concurrency: "unbounded", discard: true }
      ).pipe(Effect.forkScoped)

      return Outbox.of({
        admission: (name, key) => Effect.sync(() => Option.fromUndefinedOr(receipt(name, key))),
        transact,
        status: SubscriptionRef.changes(status),
        retryNow: Effect.sync(() => {
          sweep()
          // A settled executor has no transaction left to trigger storage repair.
          // The public retry signal stays synchronous for input handlers; storage maintenance joins its existing chain.
          void serialize(async () => {
            if (!indexDirty) return
            try {
              await persistIndex()
              changed()
            } catch (error) {
              statusError(error, "write")
            }
          }).then(refreshHeld).catch(statusError)
          if (sequenceKnown && !recovering) executor.getOnlineDetector().notifyOnline()
          else {
            void recover().then(() => {
              if (!closing && sequenceKnown) executor.getOnlineDetector().notifyOnline()
            })
          }
        }),
        withdraw: (key, name) => Effect.asVoid(takeBack(key, name)),
        handoff: (key, accept, name) =>
          Effect.gen(function*() {
            const write = yield* takeBack(key, name, true)
            yield* accept
            yield* retire(write.id, write.elsewhere)
          }),
        parked: parkedIn(options.storage, options.principal),
        discard
      })
    })
  )

/**
 * Network detectors for the outbox.
 *
 * @category constructors
 * @since 0.2.0
 */
export const Online = {
  /**
   * Always online: the outbox sends whenever it has a write, and `retryNow`
   * sends at once. For Node, a Worker or a test, where the browser's detector
   * has no `online` event to follow.
   */
  always: (): Online => {
    const listeners = new Set<() => void>()
    return {
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      notifyOnline: () => {
        for (const listener of listeners) listener()
      },
      isOnline: () => true,
      dispose: () => listeners.clear()
    }
  }
}

/**
 * A lock service: `hold(name)` waits until this program holds the exclusive
 * lock `name`, and holds it until the scope closes; with `steal`, it takes the
 * lock at once from whichever program holds it. `tryHold(name)` takes it only
 * when no program holds it or waits for it, and answers none otherwise. `lost`
 * completes when another program steals it. `@smthrs/platform-browser`'s
 * `WebLock` is one.
 *
 * @category models
 * @since 0.2.0
 */
export interface Lock {
  readonly hold: (
    name: string,
    options?: { readonly steal?: boolean }
  ) => Effect.Effect<{ readonly lost: Effect.Effect<void> }, never, Scope.Scope>
  readonly tryHold: (
    name: string
  ) => Effect.Effect<Option.Option<{ readonly lost: Effect.Effect<void> }>, never, Scope.Scope>
}

/**
 * A leader for the outbox over a lock service, so the outbox shares the
 * host's one election mechanism. Unlike the library's `WebLocksLeader`, a
 * program that doesn't get the lock waits for it, so when the leader closes,
 * the next one leads and restores the writes it stored. `requestLeadership`
 * answers what the lock says, however long it takes to say it: `true` when the
 * lock was free and this program now holds it, `false` when another program
 * holds it or waits for it. A lock granted later is reported through
 * `onLeadershipChange`.
 *
 * `take` makes this program lead at once, as the tab a person is using should:
 * it steals the lock unless this program leads already, and completes once it
 * leads. The program it took the lead from stops leading, and waits for the
 * lock again, so it leads again once this one closes. The lock is released
 * when the outbox stops or the scope closes.
 *
 * @category constructors
 * @since 0.2.0
 */
export const lockLeader = (options: {
  readonly lock: Lock
  readonly name: string
}): Effect.Effect<
  Leader & { readonly take: Effect.Effect<void>; readonly dispose: () => void },
  never,
  Scope.Scope
> =>
  Effect.gen(function*() {
    const context = yield* Effect.context<never>()
    const fork = Effect.runForkWith(context)
    const listeners = new Set<(leader: boolean) => void>()
    let leader = false
    let holding: Fiber.Fiber<void> | undefined
    // A request waits for an answer. A take waits for a grant, even across a refused request.
    const waiting = new Set<(led: boolean) => void>()
    const grants = new Set<() => void>()
    const tell = (led: boolean) => {
      const told = [...waiting]
      waiting.clear()
      for (const hear of told) hear(led)
    }
    const set = (next: boolean) => {
      if (next === leader) return
      leader = next
      for (const listener of listeners) listener(next)
      // After the outbox heard: whoever waited may write at once.
      if (next) {
        tell(true)
        const ready = [...grants]
        grants.clear()
        for (const granted of ready) granted()
      }
    }
    // Takes the lock and holds it until the scope closes; stolen, it waits for it again. `wait` waits in line, `steal`
    // takes it at once, and `try` takes it only if it is free: held elsewhere, `taken` hears so, and it waits in line.
    // It starts once `holding` names it.
    const take = (how: "wait" | "steal" | { readonly taken: () => void }) =>
      typeof how === "object"
        ? Effect.flatMap(
          options.lock.tryHold(options.name),
          Option.match({
            onSome: Effect.succeed,
            onNone: () => Effect.andThen(Effect.sync(how.taken), options.lock.hold(options.name))
          })
        )
        : options.lock.hold(options.name, how === "steal" ? { steal: true } : undefined)
    // A lock manager that refuses the request (a defect of the lock service) leaves this program not leading: whoever
    // waits hears so, and the next `requestLeadership` or `take` asks again.
    const hold = (how: "wait" | "steal" | { readonly taken: () => void }) => {
      holding = fork(
        Effect.scoped(
          Effect.yieldNow.pipe(
            Effect.andThen(take(how)),
            Effect.tap(() => Effect.sync(() => set(true))),
            Effect.flatMap((held) => held.lost)
          )
        ).pipe(
          Effect.andThen(Effect.sync(() => {
            set(false)
            hold("wait")
          })),
          Effect.catchDefect((defect) =>
            Effect.andThen(
              Effect.logWarning("outbox lock refused").pipe(
                Effect.annotateLogs({ error: defect instanceof Error ? defect.name : typeof defect })
              ),
              Effect.sync(() => {
                holding = undefined
                set(false)
                tell(false)
              })
            )
          )
        )
      )
    }
    // Interrupted at once, so a hold let go never leads: a wait is withdrawn, a held lock released.
    const letGo = () => {
      holding?.interruptUnsafe()
      holding = undefined
    }
    // Let go, nobody waits any more: a `requestLeadership` not yet answered answers that this program doesn't lead.
    const release = () => {
      letGo()
      set(false)
      tell(false)
      grants.clear()
    }
    yield* Effect.addFinalizer(() => Effect.sync(release))
    return {
      // This lock is never stolen. A successor drains its predecessor's admission before recovery or allocation.
      withAdmission: <A>(action: () => Promise<A>): Promise<A> =>
        Effect.runPromiseWith(context)(
          Effect.scoped(Effect.gen(function*() {
            yield* options.lock.hold(`${options.name}:admission`)
            return yield* Effect.promise(action)
          })).pipe(Effect.uninterruptible)
        ),
      requestLeadership: () =>
        new Promise<boolean>((answer) => {
          if (leader) return answer(true)
          // A hold already in line, or a take under way, reports its grant through `onLeadershipChange`.
          if (holding !== undefined) return answer(false)
          waiting.add(answer)
          hold({
            taken: () => {
              waiting.delete(answer)
              answer(false)
            }
          })
        }),
      releaseLeadership: release,
      isLeader: () => leader,
      onLeadershipChange: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      take: Effect.callback<void>((resume) => {
        if (leader) return resume(Effect.void)
        // It completes only once this program leads: a release before then leaves it to be interrupted.
        // A refusal answers requestLeadership(false), but a take still waits for the next grant.
        const led = () => resume(Effect.void)
        grants.add(led)
        // The wait in line is withdrawn: the steal replaces it.
        letGo()
        hold("steal")
        return Effect.sync(() => grants.delete(led))
      }),
      dispose: () => {
        release()
        listeners.clear()
      }
    }
  })
