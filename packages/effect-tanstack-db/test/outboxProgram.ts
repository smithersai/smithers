import { startOfflineExecutor } from "@tanstack/offline-transactions"
import { Context, Effect, Layer, Metric, type Scope } from "effect"
import { vi } from "vitest"
import { Collection, Outbox } from "../src/index.ts"
import { id, type memoryStorage, Note } from "./fixtures.ts"

// One program's outbox over TanStack DB's real offline executor: a `notes` collection and a `save` mutation that
// records what a server got. A test starts several on one storage, as tabs and reloads share IndexedDB.

export const until = (assertion: () => void | Promise<void>) => vi.waitFor(assertion, { timeout: 4_000, interval: 5 })

/** Runs a scoped program with metrics of its own. */
export const scoped = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) => Effect.runPromise(isolated(effect))

export const isolated = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.scoped(effect).pipe(Effect.provide(Layer.succeed(Metric.MetricRegistry, new Map())))

/** An election a test decides. */
export const election = (leading = true) => {
  const listeners = new Set<(leader: boolean) => void>()
  let now = leading
  const leader: Outbox.Leader = {
    requestLeadership: () => Promise.resolve(now),
    releaseLeadership: () => undefined,
    isLeader: () => now,
    onLeadershipChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  return {
    leader,
    lead: (next: boolean) => {
      now = next
      for (const listener of listeners) listener(next)
    }
  }
}

/** A network that starts offline; `connect` brings it online and tells the outbox, as a browser does. */
export const offline = () => {
  const detector = Outbox.Online.always()
  let online = false
  return {
    ...detector,
    isOnline: () => online,
    disconnect: () => {
      online = false
    },
    connect: () => {
      online = true
      detector.notifyOnline()
    }
  }
}

export interface World {
  readonly storage: Outbox.Options<never>["storage"]
  readonly sent: Array<string>
  readonly notes: string
}

export const world = (storage: ReturnType<typeof memoryStorage>) => ({
  storage,
  sent: [] as Array<string>,
  notes: id("notes")
})

export const program = (
  options: World & {
    readonly leader?: Outbox.Leader
    readonly online?: Outbox.Online
    readonly upgrade?: Outbox.Options<never>["upgrade"]
    readonly parked?: Outbox.Options<never>["parked"]
    readonly mutation?: Outbox.Mutation<never>
  }
) =>
  Effect.gen(function*() {
    const notes = yield* Collection.local({ id: options.notes, schema: Note, getKey: (row) => row.id })
    const context = yield* Layer.build(Outbox.layer({
      start: startOfflineExecutor,
      collections: { notes },
      storage: options.storage,
      leader: options.leader ?? election().leader,
      online: options.online ?? Outbox.Online.always(),
      ...(options.upgrade === undefined ? {} : { upgrade: options.upgrade }),
      ...(options.parked === undefined ? {} : { parked: options.parked }),
      mutations: {
        save: (params) =>
          Effect.suspend(() => {
            options.sent.push(params.idempotencyKey)
            return options.mutation?.(params) ?? Effect.void
          })
      }
    }))
    const outbox = Context.get(context, Outbox.Outbox)
    return {
      notes,
      outbox,
      save: (row: Note) => outbox.transact("save", { idempotencyKey: row.id }, Effect.asVoid(notes.insert(row)))
    }
  })
