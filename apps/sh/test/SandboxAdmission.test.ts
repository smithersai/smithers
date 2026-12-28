import { DatabaseSync } from "node:sqlite"
import { Deferred, Effect, Layer, Result } from "effect"
import { describe, expect, it } from "vitest"
import type { User } from "../src/protocol/Schemas.ts"
import { ensureCitcSandbox } from "../worker/CitcBridge.ts"
import * as CitcBridge from "../worker/CitcBridge.ts"
import { Hub, HubLive, MetadataStoreMemory, ObjectStoreMemory } from "../worker/citc/index.ts"
import { HubCore, type HubCoreOptions, type HubStore, makeMemoryHubStore } from "../worker/HubCore.ts"
import { makeDurableObjectHubStore } from "../worker/HubObject.ts"
import { repositoryAdmission } from "../worker/RepositoryAdmission.ts"

// Which sandbox a person gets, under which ID, and how many. Each rule holds for every store.

const person = (login: string, role: User["role"] = "user"): User => ({ id: "gh:" + login, login, avatarUrl: "", role })
const [ada, ben] = [person("ada"), person("ben")]
const sqlStore = (): HubStore => {
  const database = new DatabaseSync(":memory:")
  return makeDurableObjectHubStore({
    exec: (query, ...bindings) => {
      if (bindings.length === 0 && !/^\s*(select|pragma)/i.test(query)) { database.exec(query); return { toArray: () => [] } }
      const rows = database.prepare(query).all(...bindings as Array<string | number | null>) as Array<Record<string, unknown>>
      return { toArray: () => rows }
    },
  })
}
const scanned = (): HubStore => {
  const { countActiveSandboxesForUser: _a, countGlobalActiveSandboxes: _b, findActiveEmptySandbox: _c, findActiveRepoSandbox: _d, listVisibleSandboxes: _e, ...required } = makeMemoryHubStore()
  return required
}
const stores: ReadonlyArray<readonly [string, () => HubStore]> = [["memory", makeMemoryHubStore], ["scanned", scanned], ["durable object", sqlStore]]
const admission = repositoryAdmission("acme/app,a-b/c,a/b-c")
const run = Effect.runPromise
const outcome = async <A, E>(effect: Effect.Effect<A, E>) => {
  const result = await run(Effect.result(effect))
  return Result.isFailure(result) ? result.failure : result.success
}

describe.each(stores)("sandbox admission with the %s store", (_name, makeStore) => {
  const make = (options: Partial<HubCoreOptions> = {}) => {
    const store = options.store ?? makeStore()
    return { store, hub: new HubCore({ admission, ...options, store }) }
  }

  it("names every sandbox with a whole UUID and never overwrites one", async () => {
    const { hub, store } = make()
    const empty = await run(hub.openSandbox(ada, { kind: "empty" }))
    const fork = await run(hub.forkSandbox(ada, { sourceSandboxId: empty.id }))
    const uuid = /^sb-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    expect([empty.id, fork.id].filter((id) => !uuid.test(id))).toEqual([])
    expect((await run(store.listSandboxes())).length).toBe(2)
  })

  it("never serves one repository's main as another's when both shorten to the same ID", async () => {
    const { hub } = make()
    const first = await run(hub.openSandbox(ada, { kind: "repo", org: "a-b", repo: "c" }))
    expect(first).toMatchObject({ id: "main-a-b-c", repo: { org: "a-b", repo: "c" } })
    expect(await outcome(hub.openSandbox(ben, { kind: "repo", org: "a", repo: "b-c" }))).toMatchObject({ _tag: "HubTransportError", status: 409, code: "sandbox_id_conflict" })
    expect((await run(hub.openSandbox(ben, { kind: "repo", org: "a-b", repo: "c" }))).id).toBe(first.id)
  })

  it("gives each person their own sandbox on a branch and returns them to it", async () => {
    const { hub } = make()
    const open = (user: User) => run(hub.openSandbox(user, { kind: "repo", org: "acme", repo: "app", branch: "topic" }))
    const [mine, theirs] = [await open(ada), await open(ben)]
    expect([mine.ownerId, theirs.ownerId, mine.id === theirs.id]).toEqual([ada.id, ben.id, false])
    expect([(await open(ada)).id, (await open(ben)).id]).toEqual([mine.id, theirs.id])
  })

  it("holds the sandbox limit when forks arrive together", async () => {
    const release = Deferred.makeUnsafe<void>()
    const { hub, store } = make({
      limits: { maxSandboxes: 3, maxForksPerDay: 100, maxComputeMinutesPerDay: 100 },
      prepareFork: () => Deferred.await(release),
    })
    const source = await run(hub.openSandbox(ada, { kind: "empty" }))
    const forks = Promise.all(Array.from({ length: 6 }, () => outcome(hub.forkSandbox(ada, { sourceSandboxId: source.id }))))
    await run(Effect.sleep(20))
    await run(Deferred.succeed(release, undefined))
    const tags = (await forks).map((result) => "_tag" in result ? result._tag : "forked").sort()
    expect(tags).toEqual(["QuotaExceededError", "QuotaExceededError", "QuotaExceededError", "QuotaExceededError", "forked", "forked"])
    expect((await run(store.listSandboxes())).length).toBe(3)
    expect((await run(hub.quotaOf(ada))).forksToday).toBe(2)
  })

  it("opens one scratch sandbox for simultaneous requests", async () => {
    const { hub, store } = make()
    const opened = await Promise.all(Array.from({ length: 5 }, () => run(hub.openSandbox(ada, { kind: "empty" }))))
    expect([new Set(opened.map((sandbox) => sandbox.id)).size, (await run(store.listSandboxes())).length]).toEqual([1, 1])
  })

  it("keeps compute minutes that arrive while a fork prepares its storage", async () => {
    const store = makeStore()
    const now = Date.UTC(2027, 0, 5, 12)
    const { hub } = make({
      store, now: () => now,
      prepareFork: () => store.getUsage(ada.id, "2027-01-05").pipe(
        Effect.flatMap((usage) => store.saveUsage(ada.id, { ...usage, computeMinutesToday: usage.computeMinutesToday + 7 }))),
    })
    const source = await run(hub.openSandbox(ada, { kind: "empty" }))
    await run(hub.forkSandbox(ada, { sourceSandboxId: source.id }))
    expect(await run(store.getUsage(ada.id, "2027-01-05"))).toMatchObject({ computeMinutesToday: 7, forksToday: 1 })
  })

  it("lets the next person in after a fork fails to prepare", async () => {
    let refuse = true
    const { hub, store } = make({ prepareFork: () => refuse ? Effect.die(new Error("storage crashed")) : Effect.void })
    const source = await run(hub.openSandbox(ada, { kind: "empty" }))
    await expect(run(hub.forkSandbox(ada, { sourceSandboxId: source.id }))).rejects.toThrow("storage crashed")
    refuse = false
    await run(hub.forkSandbox(ada, { sourceSandboxId: source.id }))
    expect([(await run(store.listSandboxes())).length, (await run(hub.quotaOf(ada))).forksToday]).toEqual([2, 1])
  })
})

describe("opening a branch of a stored repository", () => {
  const admission = repositoryAdmission("acme/app", new Set(["operator"]))
  const storage = HubLive.pipe(Layer.provideMerge(Layer.mergeAll(MetadataStoreMemory, ObjectStoreMemory())))

  it("mounts that branch, and refuses one that does not exist before it takes a slot", async () => {
    await run(Effect.gen(function* () {
      const files = yield* Hub
      yield* files.createRepo({ actor: "operator", org: "acme", name: "app", visibility: "public" })
      yield* files.createSandbox({ actor: "operator", sandboxId: "main-acme-app", mounts: [{ repoId: "acme/app", ref: "main" }] })
      const base = yield* files.resolveRef("operator", "acme/app", "main")
      const notes = yield* files.putBlob("operator", new TextEncoder().encode("topic notes"))
      const topic = yield* files.commit({ actor: "operator", repoId: "acme/app", targetRef: "topic", baseCommitId: base.commitId, message: "Start topic",
        delta: [{ path: "notes.txt", op: "put", mode: 0o100644, sha256: notes }] })
      const store = makeMemoryHubStore()
      const hub = new HubCore({ store, admission,
        prepareBranch: (user, org, repo, branch) => CitcBridge.requireCitcBranch(user.login, org, repo, branch, admission).pipe(Effect.provideService(Hub, files)) })

      const opened = yield* hub.openSandbox(ada, { kind: "repo", org: "acme", repo: "app", branch: "topic" })
      yield* ensureCitcSandbox(ada.login, opened, admission)
      expect((yield* files.getSandbox("ada", opened.id)).mounts).toMatchObject([{ repoId: "acme/app", ref: "topic", baseCommitId: topic.commitId }])

      const missing = yield* Effect.result(hub.openSandbox(ada, { kind: "repo", org: "acme", repo: "app", branch: "nope" }))
      expect(Result.isFailure(missing) && missing.failure).toMatchObject({ _tag: "HubTransportError", status: 404, code: "branch_not_found" })
      expect((yield* store.listSandboxes()).map((sandbox) => sandbox.branch)).toEqual(["topic"])

      // A fork's branch is a label for its own storage ref, so it still starts from the default branch.
      yield* ensureCitcSandbox(ada.login, { ...opened, id: "sb-fork", branch: "ada/label", parentSandboxId: opened.id }, admission)
      expect((yield* files.getSandbox("ada", "sb-fork")).mounts[0]).toMatchObject({ ref: "main", baseCommitId: base.commitId })
    }).pipe(Effect.provide(storage)))
  })
})
