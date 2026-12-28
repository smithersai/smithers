/**
 * Reads and mutations shared by collections and live queries.
 *
 * @since 0.1.0
 */

import {
  type ChangeMessage,
  type Collection as TanStackCollection,
  SyncCleanupError,
  type Transaction as TanStackTransaction
} from "@tanstack/db"
import type * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { type Change, type Key, LoadFailed, MutationRefused, type Transaction, TransactionFailed } from "./model.ts"
import { telemetryKind } from "./telemetry.ts"

type Readable<A extends object, K extends Key> = Pick<
  TanStackCollection<A, K, any>,
  "toArray" | "preload" | "subscribeChanges"
>

// The streams reading each collection, ended as its scope closes. TanStack DB's own statuses can't end them: a
// collection in `error` can become `ready` again, and its streams then go on.
const streams = new WeakMap<object, Set<() => void>>()

/**
 * Runs `end` as `collection`'s scope closes, unless the surrounding scope
 * closes first.
 *
 * @category lifecycle
 * @since 0.4.0
 */
export const endsWith = (collection: object, end: () => void): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const ends = streams.get(collection) ?? new Set()
      streams.set(collection, ends.add(end))
      return ends
    }),
    (ends) => Effect.sync(() => ends.delete(end))
  ).pipe(Effect.asVoid)

/**
 * Cleans a collection up as its scope closes, and ends the streams reading
 * it. A cleanup that fails is logged as `collection cleanup failed` with the
 * collection kind and a fixed error category. A cleanup failure never fails
 * the scope.
 *
 * @category lifecycle
 * @since 0.1.0
 */
export const release = (collection: Pick<TanStackCollection<any, any, any>, "id" | "cleanup">): Effect.Effect<void> =>
  Effect.tryPromise(() => {
    for (const end of streams.get(collection) ?? []) end()
    return collection.cleanup()
  }).pipe(
    Effect.catch((error) =>
      Effect.flatMap(telemetryKind(collection.id), (kind) =>
        Effect.logWarning("collection cleanup failed").pipe(
          Effect.annotateLogs({
            collection: kind,
            error: error.cause instanceof SyncCleanupError ? "SyncCleanupError" : "Error"
          })
        ))
    )
  )

/**
 * A collection's rows as they are now.
 *
 * @category reads
 * @since 0.1.0
 */
export const toArray = <A extends object, K extends Key>(
  collection: Readable<A, K>
): Effect.Effect<ReadonlyArray<A>> => Effect.sync(() => collection.toArray)

/**
 * Starts a collection's sync and waits for its first rows; failing with `LoadFailed`.
 *
 * @category reads
 * @since 0.1.0
 */
export const preload = <A extends object, K extends Key>(
  collection: Readable<A, K>
): Effect.Effect<void, LoadFailed> =>
  Effect.tryPromise({ try: () => collection.preload(), catch: (cause) => new LoadFailed({ cause }) })

/**
 * A collection's changes as a `Stream`, subscribed when the stream starts and
 * ended as the collection's scope closes.
 *
 * @category reads
 * @since 0.1.0
 */
export const changes = <A extends object, K extends Key>(
  collection: Readable<A, K>,
  options: { readonly initial?: boolean } = {}
): Stream.Stream<ReadonlyArray<Change<A, K>>> =>
  // Subscribes as the stream starts, in the stream's own fiber, so no change after that is missed.
  Stream.unwrap(Effect.gen(function*() {
    const queue = yield* Queue.unbounded<ReadonlyArray<Change<A, K>>, Cause.Done>()
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        // `false`, not absent: without initial state TanStack DB then delivers every change, including those to
        // rows that existed before the subscription.
        collection.subscribeChanges((batch) => Queue.offerUnsafe(queue, batch.map(change)), {
          includeInitialState: options.initial === true
        })
      ),
      (subscription) => Effect.sync(() => subscription.unsubscribe())
    )
    yield* endsWith(collection, () => Queue.endUnsafe(queue))
    return Stream.fromQueue(queue)
  }))

/**
 * The first row that satisfies `match`: one there now, or the first a change
 * then shows. It stops listening once it has one, is interrupted, or `match`
 * throws, which is a defect of the waiter alone, never of the write shown.
 *
 * @category reads
 * @since 0.2.0
 */
export const awaitRow = <A extends object, K extends Key>(
  collection: Pick<TanStackCollection<A, K, any>, "subscribeChanges">,
  match: (row: A) => boolean
): Effect.Effect<A> =>
  Effect.callback<A>((resume) => {
    let found = false
    // TanStack DB hands over the rows there now inside `subscribeChanges`, before it returns the subscription.
    const listening: { subscription?: { readonly unsubscribe: () => void } } = {}
    const settle = (result: Effect.Effect<A>) => {
      found = true
      listening.subscription?.unsubscribe()
      resume(result)
    }
    const subscription = collection.subscribeChanges((batch) => {
      // TanStack DB calls this inside the writer's own call, so an error thrown here would refuse a write it applied.
      try {
        const shown = batch.find((message) => message.type !== "delete" && match(message.value))
        if (shown !== undefined) settle(Effect.succeed(shown.value))
      } catch (error) {
        settle(Effect.die(error))
      }
    }, { includeInitialState: true })
    listening.subscription = subscription
    if (found) subscription.unsubscribe()
    return Effect.sync(() => subscription.unsubscribe())
  })

const change = <A extends object, K extends Key>(message: ChangeMessage<A, K>): Change<A, K> => ({
  type: message.type,
  key: message.key,
  value: message.value,
  previousValue: message.previousValue
})

/**
 * Applies a TanStack DB mutation as an Effect: `MutationRefused` when it throws, else its transaction.
 *
 * @category mutations
 * @since 0.1.0
 */
export const mutate = (
  operation: MutationRefused["operation"],
  apply: () => TanStackTransaction<any>
): Effect.Effect<Transaction, MutationRefused> =>
  Effect.try({ try: apply, catch: (cause) => new MutationRefused({ operation, cause }) }).pipe(
    Effect.map(receipt)
  )

/**
 * One actual TanStack persistence receipt, shared by mutations and pending-key reads.
 * @private
 * @since 0.1.0
 */
export const receipt = (transaction: TanStackTransaction<any>): Transaction => ({
  id: transaction.id,
  persisted: Effect.tryPromise({
    try: () => transaction.isPersisted.promise,
    catch: (cause) => new TransactionFailed({ cause })
  }).pipe(Effect.asVoid)
})
