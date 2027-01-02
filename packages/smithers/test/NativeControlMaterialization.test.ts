/** One embedded engine keeps atomic writes across independently assembled consumers. */
import { ScriptedJudge } from "@smthrs/agent"
import { Control, ControlRuntime } from "@smthrs/control"
import { Journal } from "@smthrs/journal"
import { RunStore } from "@smthrs/run-store"
import { Cause, Clock, Context, Deferred, Effect, Exit, Fiber, Layer, Logger } from "effect"
import { SqlClient } from "effect/sql/SqlClient"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import * as NativeControl from "../src/internal/NativeControl.ts"
import { platform } from "../src/internal/NodeControlHost.ts"

const project = async () => {
  const root = await mkdtemp(join(tmpdir(), "control-materialization-"))
  const directory = join(root, ".smithers", "flows", "review")
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, "flow.mdx"), "---\ndescription: Review\nmodel: anthropic:test-model\n---\nReview\n")
  return root
}

it.each(["control-first", "runtime-first"] as const)(
  "rolls back an embedded plan with its external journal (%s)",
  async (order) => {
    const root = await project()
    try {
      const clients = new Map<string, Set<SqlClient>>()
      const host = NativeControl.make({
        ...platform,
        database: (filename) =>
          platform.database(filename).pipe(Layer.tap((services) =>
            Effect.sync(() => {
              const connections = clients.get(filename) ?? new Set<SqlClient>()
              connections.add(Context.get(services, SqlClient))
              clients.set(filename, connections)
            })
          ))
      })
      const registry = host.layerRegistry(root)
      const original = host.engineDurable(root, registry)
      const ready = Deferred.makeUnsafe<void>()
      const runtime = original.runtime.pipe(Layer.tap(() => Deferred.succeed(ready, undefined)))
      const engine = { ...original, runtime }
      const control = host.layerControl(
        { root, evaluator: ScriptedJudge.layer, startsRuns: false },
        registry,
        engine
      )
      const external = Layer.merge(runtime, engine.journal)
      const afterReady = <A, E, R>(layer: Layer.Layer<A, E, R>) =>
        Layer.unwrap(Deferred.await(ready).pipe(Effect.as(layer)))
      const composition = order === "control-first"
        ? Layer.merge(control, afterReady(external))
        : Layer.merge(afterReady(control), external)
      await Effect.runPromise(
        Effect.gen(function*() {
          const control = yield* Control.Control
          const journal = yield* Journal.Journal
          const runtime = yield* ControlRuntime.ControlRuntime
          const result = yield* Effect.exit(
            journal.transact(Effect.gen(function*() {
              yield* control.plan({ flowId: "review", input: {} })
              return yield* Effect.fail("rollback-materialized-plan")
            })).pipe(Effect.timeout("3 seconds"))
          )
          expect(Exit.isFailure(result) && Cause.squash(result.cause)).toBe("rollback-materialized-plan")
          expect((yield* runtime.queryPlans({ limit: 10 })).plans).toEqual([])
          expect(clients.size).toBeGreaterThan(0)
          for (const [filename, connections] of clients) expect(connections.size, filename).toBe(1)
        }).pipe(Effect.provide(composition), Effect.scoped)
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  30_000
)

it("materializes an engine outside an existing layer graph", async () => {
  const root = await project()
  try {
    const host = NativeControl.make(platform)
    const registry = host.layerRegistry(root)
    const engine = host.engineDurable(root, registry)
    await Effect.runPromise(
      Effect.gen(function*() {
        const materialized = yield* host.materializeEngine(engine)
        yield* Effect.gen(function*() {
          const runtime = yield* ControlRuntime.ControlRuntime
          const { card } = yield* runtime.plan({ flowId: "review", input: {} })
          expect(card.flowId).toBe("review")
          expect((yield* runtime.queryPlans({ limit: 10 })).plans).toHaveLength(1)
        }).pipe(Effect.provide(materialized.runtime))
      }).pipe(Effect.scoped)
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it("checks committed ownership at activation while a cancellation holds the control writer", async () => {
  const root = await project()
  try {
    let activate: Parameters<typeof platform.runtime>[0]["canActivate"]
    let execute: Parameters<typeof platform.runtime>[0]["canExecute"]
    const queued: Array<Effect.Effect<boolean>> = []
    let opened = 0
    let closed = 0
    const host = NativeControl.make({
      ...platform,
      observe: (filename) =>
        platform.observe(filename).pipe(Layer.tap(() =>
          Effect.gen(function*() {
            opened++
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                closed++
              })
            )
          })
        )),
      runtime: (options, boundary, sandbox, registrations, ...registry) => {
        activate = options.canActivate
        execute = options.canExecute
        return platform.runtime(options, boundary, sandbox, registrations, ...registry)
      }
    })
    const registry = host.layerRegistry(root)
    await Effect.runPromise(
      Effect.gen(function*() {
        // The embedded engine selected a different control database from the caller's default.
        const stateRoot = join(root, "control-state")
        const engine = yield* host.materializeEngine(host.engineDurable(root, registry, { stateRoot }))
        const control = host.layerControl({ root, evaluator: ScriptedJudge.layer, startsRuns: false }, registry, engine)
        yield* Effect.gen(function*() {
          const sql = yield* SqlClient
          const runs = yield* RunStore.RunStore
          const owner = { hostId: "peer", pid: process.pid + 1, nonce: "active" }
          const claim = (row: RunStore.RunRow) =>
            Effect.gen(function*() {
              const now = yield* Clock.currentTimeMillis
              expect((yield* runs.claimAndOwn(row.runId, row, owner, now))._tag).toBe("Activated")
            })
          yield* runs.create("committed", "{}")
          yield* runs.create("pending", "{}")
          const committed = yield* runs.get("committed")
          const pending = yield* runs.get("pending")
          yield* claim(committed)

          // A cancellation holding this connection can itself be waiting for
          // the engine writer. The activation fence must read committed state
          // without waiting for this transaction or seeing its pending claim.
          const entered = yield* Deferred.make<void>()
          const release = yield* Deferred.make<void>()
          const writer = yield* Effect.forkChild(sql.withTransaction(Effect.gen(function*() {
            yield* claim(pending)
            yield* Deferred.succeed(entered, undefined)
            yield* Deferred.await(release)
          })))
          const decisions = yield* Effect.gen(function*() {
            yield* Deferred.await(entered)
            return yield* Effect.all([activate!(committed), activate!(pending)], { concurrency: "unbounded" })
          }).pipe(Effect.timeout("5 seconds"), Effect.ensuring(Deferred.succeed(release, undefined)))
          yield* Fiber.join(writer)
          expect(decisions).toEqual([false, true])
          expect(yield* activate!(pending)).toBe(false)
          expect(opened).toBe(1)
          expect(closed).toBe(0)
          // The native scheduler can hold these effects across host teardown.
          // Running either one then must leave the row parked without reading
          // a closed connection or opening another reader.
          queued.push(activate!(pending), execute!(pending))
        }).pipe(Effect.provide(Layer.merge(control, engine.stores)))
      }).pipe(Effect.scoped)
    )
    expect(closed).toBe(1)
    const warnings: Array<unknown> = []
    const capture = Logger.layer([Logger.make((entry) => {
      if (entry.logLevel === "Warn" || entry.logLevel === "Error") warnings.push(entry.message)
    })])
    const results = await Effect.runPromise(Effect.all(queued).pipe(Effect.provide(capture)))
    expect(results).toEqual([false, false])
    expect(warnings).toEqual([])
    expect([opened, closed]).toEqual([1, 1])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
