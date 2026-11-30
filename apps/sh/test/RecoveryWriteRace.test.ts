import { DatabaseSync } from "node:sqlite"
import { Deferred, Effect, Exit, Fiber } from "effect"
import { describe, expect, it } from "vitest"
import type { Changeset } from "../src/protocol/Schemas.ts"
import { HubCore, makeMemoryHubStore, type HubStore } from "../worker/HubCore.ts"
import { makeDurableObjectHubStore } from "../worker/HubObject.ts"

const user = { id: "race-owner", login: "race-owner", avatarUrl: "", role: "user" as const }
const fixture = (kind: "Memory" | "SQLite") => {
  const db = kind === "SQLite" ? new DatabaseSync(":memory:") : undefined
  const store = db ? makeDurableObjectHubStore({ exec: (query, ...bindings) => {
    if (query.trim().startsWith("CREATE TABLE")) { db.exec(query); return { toArray: () => [] } }
    const statement = db.prepare(query)
    if (statement.columns().length) return { toArray: () => statement.all(...bindings as Array<string | number | null>) as Array<Record<string, unknown>> }
    statement.run(...bindings as Array<string | number | null>)
    return { toArray: () => [] }
  } }) : makeMemoryHubStore()
  return { store, close: () => db?.close() }
}

describe.each(["Memory", "SQLite"] as const)("Stop write fences: %s", kind => {
  it.each(["stopping", "stopped", "recovery-required"] as const)("rejects preauthorized writes after %s wins and permits clear", async status => {
    for (const operation of ["commit", "lease"] as const) {
      const state = fixture(kind)
      try {
        await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
          const entered = yield* Deferred.make<void>()
          const release = yield* Deferred.make<void>()
          let armed = false
          const store: HubStore = { ...state.store, modifySandbox: (id, update) => Effect.gen(function* () {
            if (armed) { armed = false; yield* Deferred.succeed(entered, undefined); yield* Deferred.await(release) }
            return yield* state.store.modifySandbox(id, update)
          }) }
          const hub = new HubCore({ store })
          const sandbox = yield* hub.openSandbox(user, { kind: "empty" })
          armed = true
          const write = operation === "commit"
            ? hub.recordCommit(user, sandbox.id, { sha: "racing-commit", message: "must not land", author: user.login, branch: sandbox.branch })
            : hub.updateLease(sandbox.id, () => ({ driver: { type: "human", id: user.id, label: user.login }, viewers: [], acquiredAt: 1 }))
          const fiber = yield* Effect.forkChild(write)
          yield* Deferred.await(entered)
          const pending = yield* hub.requestStopSandbox(user, sandbox.id)
          if (status !== "stopping") yield* hub.finalizeStopSandbox(user, sandbox.id, status === "stopped"
            ? { sandboxId: sandbox.id, operationId: pending.stopOperationId!, checkpointKind: "pristine", checkpointId: "host-proof", computeStopped: true }
            : { sandboxId: sandbox.id, operationId: pending.stopOperationId!, outcome: "compute-absent", computeStopped: true, absenceVerified: true, checkpointAvailable: false })
          yield* Deferred.succeed(release, undefined)
          expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true)
          const after = yield* state.store.getSandbox(sandbox.id)
          expect(after?.status).toBe(status)
          expect(after?.commits).toEqual([])
          expect(after?.headCommit).toBeNull()
          expect(after?.lease.driver).toBeNull()
          expect((yield* hub.updateLease(sandbox.id, () => ({ driver: null, viewers: [], acquiredAt: null }))).status).toBe(status)
        })))
      } finally { state.close() }
    }
  })

  it("atomically guards changeset insertion and completion against stopped source state", async () => {
    const { store, close } = fixture(kind)
    try {
      await Effect.runPromise(Effect.gen(function* () {
        const hub = new HubCore({ store })
        const sandbox = yield* hub.openSandbox(user, { kind: "empty" })
        const capturing: Changeset = { id: "capturing", sandboxId: sandbox.id, repo: { org: "fixture", repo: "repo", defaultBranch: "main" }, branch: "fork", baseBranch: "main", parentChangesetId: null, title: "Review", status: "capturing", commits: [], authorId: user.id, authorLogin: user.login, stackIndex: 0, createdAt: 1, mergedAt: null }
        expect(yield* store.compareAndSwapChangeset(capturing.id, null, capturing, sandbox.id)).toBe(true)
        yield* hub.requestStopSandbox(user, sandbox.id)
        expect(yield* store.compareAndSwapChangeset("late", null, { ...capturing, id: "late" }, sandbox.id)).toBe(false)
        expect(yield* store.compareAndSwapChangeset(capturing.id, capturing, { ...capturing, status: "open" }, sandbox.id)).toBe(false)
        expect((yield* store.getChangeset(capturing.id))?.status).toBe("capturing")
        expect(yield* store.getChangeset("late")).toBeNull()
      }))
    } finally { close() }
  })
})
