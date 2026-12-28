import { Effect, Layer, Result } from "effect"
import { describe, expect, it } from "vitest"
import { personGuardedCitcHub } from "../worker/CitcPersonPolicy.ts"
import { Hub, HubLive, HubStorageError, MetadataStore, MetadataStoreMemory, type MetadataStoreService, ObjectStoreMemory } from "../worker/citc/index.ts"

// Publishing touches several records. These stop storage at each step and check that what
// remains is either all of the change or none of it.

type Fault = (operation: keyof MetadataStoreService, args: ReadonlyArray<unknown>) => "fail" | undefined
const withFaults = (fault: { current: Fault }) => HubLive.pipe(Layer.provideMerge(Layer.mergeAll(
  ObjectStoreMemory(),
  Layer.effect(MetadataStore, Effect.map(MetadataStore, (store) => {
    const guard = <A>(operation: keyof MetadataStoreService, args: ReadonlyArray<unknown>, run: Effect.Effect<A, HubStorageError>) =>
      Effect.suspend(() => fault.current(operation, args) === "fail"
        ? Effect.fail(new HubStorageError({ operation, message: "Injected storage outage" })) : run)
    return {
      atomic: (transaction) => guard("atomic", [transaction], store.atomic(transaction)),
      get: (namespace, key) => guard("get", [namespace, key], store.get(namespace, key)),
      put: (namespace, key, value) => guard("put", [namespace, key], store.put(namespace, key, value)),
      createIfAbsent: (namespace, key, value) => guard("createIfAbsent", [namespace, key], store.createIfAbsent(namespace, key, value)),
      compareAndSwap: (namespace, key, expected, next) => guard("compareAndSwap", [namespace, key], store.compareAndSwap(namespace, key, expected, next)),
      del: (namespace, key) => guard("del", [namespace, key], store.del(namespace, key)),
      list: (namespace, prefix) => guard("list", [namespace], store.list(namespace, prefix)),
    } satisfies MetadataStoreService
  })).pipe(Layer.provide(MetadataStoreMemory)),
)))
const none: Fault = () => undefined
const writes = new Set(["atomic", "put", "createIfAbsent", "compareAndSwap"])
/** Fail the nth write and only that one. */
const failWrite = (target: number): Fault => {
  let seen = 0
  return (operation) => writes.has(operation) && ++seen === target ? "fail" : undefined
}
const app = { actor: "ada", org: "acme", name: "app", visibility: "public" as const }

describe("creating a repository", () => {
  it("can be retried after storage fails at any write", async () => {
    let failures = 0
    for (let target = 1; target <= 20; target++) {
      const fault = { current: none }
      const finished = await Effect.runPromise(Effect.gen(function* () {
        const hub = yield* Hub
        fault.current = failWrite(target)
        const first = yield* Effect.result(hub.createRepo(app))
        fault.current = none
        if (Result.isSuccess(first)) return true
        failures++
        // Nothing half-made is visible, and the same request then succeeds.
        expect([target, yield* hub.listRepos("ada")]).toEqual([target, []])
        yield* hub.createRepo(app)
        expect(yield* hub.getRole("ada", "acme/app")).toBe("maintainer")
        expect((yield* hub.resolveRef("ada", "acme/app", "main")).commitId).toMatch(/^[0-9a-f]+$/)
        return false
      }).pipe(Effect.provide(withFaults(fault))))
      if (finished) break
    }
    expect(failures).toBeGreaterThan(0)
  })

  it("gives the name to one of two simultaneous requests and leaves the other without a role", async () => {
    await Effect.runPromise(Effect.gen(function* () {
      const hub = yield* Hub
      const attempts = yield* Effect.all(["ada", "ben"].map((actor) => Effect.result(hub.createRepo({ ...app, actor, visibility: "private" }))), { concurrency: "unbounded" })
      expect(attempts.filter(Result.isSuccess).length).toBe(1)
      const lost = attempts.find(Result.isFailure)
      expect(lost?.failure).toMatchObject({ _tag: "HubConflictError", message: "repository acme/app already exists" })
      const loser = Result.isSuccess(attempts[0]!) ? "ben" : "ada"
      expect(yield* hub.getRole(loser, "acme/app")).toBeUndefined()
    }).pipe(Effect.provide(withFaults({ current: none }))))
  })
})

describe("landing a stack", () => {
  it("closes the stack with the commit it lands, at whatever write storage fails", async () => {
    let failures = 0
    for (let target = 1; target <= 20; target++) {
      const fault = { current: none }
      const finished = await Effect.runPromise(Effect.gen(function* () {
        const hub = yield* Hub
        yield* hub.createRepo(app)
        const before = yield* hub.resolveRef("ada", "acme/app", "main")
        const stack = yield* hub.createStack({ actor: "ada", repoId: "acme/app" })
        const file = yield* hub.putBlob("ada", new TextEncoder().encode("landed"))
        yield* hub.commit({ actor: "ada", repoId: "acme/app", targetRef: stack.headRef, message: "Add a file", delta: [{ path: "a.txt", op: "put", mode: 0o100644, sha256: file }] })
        fault.current = failWrite(target)
        const landed = yield* Effect.result(hub.landStack({ actor: "ada", repoId: "acme/app", stackId: stack.stackId }))
        fault.current = none
        const main = yield* hub.resolveRef("ada", "acme/app", "main")
        const status = (yield* hub.getStack("ada", "acme/app", stack.stackId)).status
        expect([target, status]).toEqual([target, main.commitId === before.commitId ? "open" : "landed"])
        if (Result.isSuccess(landed)) {
          expect(main.commitId).toBe(landed.success.commitId)
          expect(Result.isFailure(yield* Effect.result(hub.landStack({ actor: "ada", repoId: "acme/app", stackId: stack.stackId })))).toBe(true)
          return true
        }
        failures++
        expect((yield* hub.landStack({ actor: "ada", repoId: "acme/app", stackId: stack.stackId })).commitId).toMatch(/^[0-9a-f]+$/)
        return false
      }).pipe(Effect.provide(withFaults(fault))))
      if (finished) break
    }
    expect(failures).toBeGreaterThan(0)
  })
})

describe("protecting the default branch", () => {
  it("refuses an agent's write to main when storage cannot say which branch is the default", async () => {
    const fault = { current: none }
    await Effect.runPromise(Effect.gen(function* () {
      const storage = yield* Hub
      yield* storage.createRepo(app)
      const before = yield* storage.resolveRef("ada", "acme/app", "main")
      const guarded = personGuardedCitcHub(storage)
      const input = { actor: "ada", repoId: "acme/app", targetRef: "main", message: "agent write", delta: [] }
      expect(yield* Effect.result(guarded.commit(input))).toMatchObject({ failure: { _tag: "HubPermissionError", message: "person_only" } })

      // Only the policy's own lookup fails. The write that follows would succeed.
      let lookups = 0
      fault.current = (operation, [namespace]) => operation === "get" && namespace === "repo" && ++lookups === 1 ? "fail" : undefined
      const refused = yield* Effect.result(guarded.commit(input))
      fault.current = none
      expect((yield* storage.resolveRef("ada", "acme/app", "main")).commitId).toBe(before.commitId)
      expect(refused).toMatchObject({ failure: { _tag: "HubStorageError" } })
      expect(lookups).toBe(1)
    }).pipe(Effect.provide(withFaults(fault))))
  })
})
