import { Effect, Layer, ManagedRuntime, Metric } from "effect"
import { describe, expect, it } from "vitest"
import { makeFetchHubClient } from "../src/client/HubClient.ts"
import { HubTransportError } from "../src/protocol/Errors.ts"
import { sessionCookieHeader, signUserToken } from "../worker/Auth.ts"
import { handleCodeModeMcp } from "../worker/CodeModeMcp.ts"
import { HubCore, makeMemoryHubStore } from "../worker/HubCore.ts"
import { repositoryAdmission } from "../worker/RepositoryAdmission.ts"
import { authorizeCitcSandboxRead, changesetStorageCallbacks, ensureCitcSandbox, forkCitcSandbox, handleCitcHubHttp, prepareCitcRepository } from "../worker/CitcBridge.ts"
import { BoxStorageIdentity } from "../worker/BoxStorageScope.ts"
import { resolveSandboxExecution } from "../worker/SandboxExecution.ts"
import { Hub, HubLive, MetadataStoreMemory, ObjectStoreMemory } from "../worker/citc/index.ts"
import { handleRequest } from "../worker/Router.ts"
import type { SandboxStopOutcome } from "../worker/SandboxStop.ts"

const user = { id: "recovery-owner", login: "recovery-owner", role: "user" as const, avatarUrl: "" }
const run = Effect.runPromise
const absence = (sandboxId: string, operationId: string) => ({ sandboxId, operationId, outcome: "compute-absent" as const, computeStopped: true as const, absenceVerified: true as const, checkpointAvailable: false as const })

describe("confirmed absence without a checkpoint", () => {
  it("retains metadata, releases quota, reports recovery and refuses all execution paths", async () => {
    const store = makeMemoryHubStore()
    const hub = new HubCore({ store })
    const sandbox = await run(hub.openSandbox(user, { kind: "empty" }))
    const recorded = await run(hub.recordCommit(user, sandbox.id, { sha: "historical-display", message: "Retained metadata", author: user.login, branch: sandbox.branch }))
    const auth = { sessionSecret: "disposable-recovery-proof-secret", allowDevLogin: false, maintainerLogins: new Set<string>() }
    const token = await run(signUserToken(user, auth.sessionSecret))
    let stops = 0
    const terminal = {
      stop: (id: string, operationId: string) => Effect.sync(() => { stops++; return absence(id, operationId) }),
      exec: () => Effect.die("Recovery executed compute"), send: () => Effect.die("Recovery wrote compute"), screen: () => Effect.die("Recovery read compute"),
    }
    const deps = { hub, auth, terminal, ws: { upgrade: () => Effect.die("Recovery upgraded socket") }, citc: { handleHttp: () => Effect.die("Recovery touched storage"), ensureSandbox: () => Effect.die("Recovery initialized storage"), forkSandbox: () => Effect.die("Recovery forked storage") } }
    const fetchImpl: typeof fetch = (input, init) => run(handleRequest(new Request(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init), deps))
    const client = makeFetchHubClient({ baseUrl: "https://fixture", token, fetchImpl })
    expect((await run(hub.quotaOf(user))).activeSandboxes).toBe(1)
    const completed = await run(client.stopSandbox(sandbox.id))
    expect(completed.sandbox.status).toBe("recovery-required")
    expect(completed.quota.activeSandboxes).toBe(0)
    expect(completed.sandbox.commits).toEqual(recorded.sandbox.commits)
    expect(completed.sandbox.headCommit).toEqual(recorded.sandbox.headCommit)
    expect(completed.sandbox.lease.driver).toBeNull()
    expect((await run(client.getSandbox(sandbox.id))).status).toBe("recovery-required")
    expect((await run(client.listSandboxes())).sandboxes).toContainEqual(expect.objectContaining({ id: sandbox.id, status: "recovery-required" }))
    const repeated = await run(client.stopSandbox(sandbox.id))
    expect(repeated.sandbox.stopOperationId).toBe(completed.sandbox.stopOperationId)
    expect(stops).toBe(1)
    const journal = JSON.parse((await run(store.journal.get("sandbox-stop/receipt/" + completed.sandbox.stopOperationId)))!)
    expect(journal).toEqual(absence(sandbox.id, completed.sandbox.stopOperationId!))
    expect(journal).not.toHaveProperty("checkpointId")
    for (const [action, method] of [["exec", "POST"], ["ws", "GET"], ["fork", "POST"], ["commit", "POST"]] as const) {
      const response = await fetchImpl(`https://fixture/api/sandboxes/${sandbox.id}/${action}`, { method, headers: { authorization: "Bearer " + token, "content-type": "application/json" }, ...(method === "POST" ? { body: JSON.stringify({ command: "blocked", sha: "blocked", message: "blocked" }) } : {}) })
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ error: "sandbox_recovery_required" })
    }
    for (const operation of ["exec", "send", "screen"]) {
      const result = await run(handleCodeModeMcp(hub, terminal, user, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "smithers_execute", arguments: { code: `return await smithers.terminal.${operation}(${JSON.stringify(sandbox.id)}, "blocked");` } } }))
      expect(result.result).toMatchObject({ isError: true })
      expect(JSON.stringify(result.result)).toContain("Recovery required")
    }
    expect((await run(hub.openSandbox(user, { kind: "empty" }))).id).not.toBe(sandbox.id)
  })

  it("keeps quota charged on missing, mismatched or contradictory absence evidence", async () => {
    for (const patch of [{ absenceVerified: false }, { computeStopped: false }, { sandboxId: "other" }, { operationId: "other" }, { checkpointAvailable: true }, { checkpointId: "invented" }]) {
      const hub = new HubCore({ store: makeMemoryHubStore() })
      const sandbox = await run(hub.openSandbox(user, { kind: "empty" }))
      const pending = await run(hub.requestStopSandbox(user, sandbox.id))
      const outcome = { ...absence(sandbox.id, pending.stopOperationId!), ...patch } as unknown as SandboxStopOutcome
      expect((await run(Effect.result(hub.finalizeStopSandbox(user, sandbox.id, outcome))))._tag).toBe("Failure")
      expect((await run(hub.getSandbox(sandbox.id, false))).status).toBe("stopping")
      expect((await run(hub.quotaOf(user))).activeSandboxes).toBe(1)
    }
  })
  it("uses real read-only ACLs for REST and MCP detail/list, including repository-filtered rows", async () => {
    const runtime = ManagedRuntime.make(HubLive.pipe(Layer.provideMerge(Layer.mergeAll(MetadataStoreMemory, ObjectStoreMemory()))))
    try {
      const storage = await runtime.runPromise(Hub)
      const admission = repositoryAdmission("recovery/repo", new Set([user.login]))
      const callbacks = await runtime.runPromise(changesetStorageCallbacks(admission))
      const hub = new HubCore({ store: makeMemoryHubStore(), admission, changesetStorage: callbacks,
        authorizeRecoveryRead: (viewer, value) => authorizeCitcSandboxRead(viewer.login, value, admission).pipe(Effect.provideService(Hub, storage)),
        prepareRepository: (viewer, org, repo) => prepareCitcRepository(viewer.login, org, repo, admission).pipe(Effect.provideService(Hub, storage)),
        prepareFork: (viewer, source, fork) => forkCitcSandbox(viewer.login, source.id, fork, admission).pipe(Effect.provideService(Hub, storage)),
      })
      const secret = "readonly-recovery-acl-fixture"
      const auth = { sessionSecret: secret, allowDevLogin: false, maintainerLogins: new Set(["other"]) }
      const deps = { hub, auth, terminal: { exec: () => Effect.die("Read executed"), send: () => Effect.die("Read sent"), screen: () => Effect.die("Read read terminal") }, ws: { upgrade: () => Effect.die("Read upgraded") }, citc: {
        ensureSandbox: (actor: string, value: import("../src/protocol/Schemas.ts").Sandbox) => ensureCitcSandbox(actor, value, admission).pipe(Effect.provideService(Hub, storage)),
        forkSandbox: (actor: string, source: string, value: import("../src/protocol/Schemas.ts").Sandbox) => forkCitcSandbox(actor, source, value, admission).pipe(Effect.provideService(Hub, storage)),
        handleHttp: (request: Request, verifiedActor?: string, options?: { readonly personAction?: true }) => handleCitcHubHttp(request, { sessionSecret: secret, storageBackend: "memory", admission, ...(verifiedActor ? { verifiedActor } : {}), ...(options?.personAction ? { personAction: true as const } : {}) }).pipe(Effect.provideService(Hub, storage)),
      } }
      const ownerToken = await run(signUserToken(user, secret))
      const ownerHeaders = { cookie: sessionCookieHeader(ownerToken, false).split(";")[0]!, origin: "https://fixture", "content-type": "application/json" }
      const provisioned = await run(handleRequest(new Request("https://fixture/api/hub/v1/repos", { method: "POST", headers: ownerHeaders, body: JSON.stringify({ org: "ReCoVeRy", name: "RePo.git", visibility: "public" }) }), deps))
      expect(provisioned.status).toBe(201)
      expect(await provisioned.json()).toMatchObject({ id: "recovery/repo" })
      for (const kind of ["empty", "repo"] as const) {
        const opened = await run(handleRequest(new Request("https://fixture/api/sandboxes/open", { method: "POST", headers: ownerHeaders, body: JSON.stringify(kind === "empty" ? { kind } : { kind, org: "ReCoVeRy", repo: "RePo.git" }) }), deps))
        expect(opened.status).toBe(201)
        let sandbox = (await opened.json()).sandbox as import("../src/protocol/Schemas.ts").Sandbox
        if (kind === "repo") {
          expect(sandbox.id).toBe("main-recovery-repo")
          expect(sandbox.repo).toMatchObject({ org: "recovery", repo: "repo" })
          const legacyMain = { ...sandbox, repo: { ...sandbox.repo!, org: "ReCoVeRy", repo: "RePo.git" } }
          await run(ensureCitcSandbox(user.login, legacyMain, admission).pipe(Effect.provideService(Hub, storage)))
          await run(authorizeCitcSandboxRead(user.login, legacyMain, admission).pipe(Effect.provideService(Hub, storage)))
          const mainExec = await runtime.runPromise(resolveSandboxExecution(legacyMain, admission))
          expect(mainExec).toEqual({ sandboxId: "main-recovery-repo", actor: user.login, repoIds: ["recovery/repo"] })
          expect(new BoxStorageIdentity().bind(legacyMain, mainExec)).toBe(true)
          const forked = await run(handleRequest(new Request(`https://fixture/api/sandboxes/${sandbox.id}/fork`, { method: "POST", headers: ownerHeaders, body: JSON.stringify({ branch: "owned-draft" }) }), deps))
          expect(forked.status).toBe(201)
          sandbox = (await forked.json()).sandbox
          const backing = await run(storage.getSandbox(user.login, sandbox.id))
          expect(backing.mounts).toHaveLength(1)
          expect(backing.mounts[0]).toMatchObject({ repoId: "recovery/repo", ref: `stacks/${user.login}/${sandbox.id}`, writable: true })
          // Existing mixed-case metadata must authorize the same immutable mount
          // without rewriting its historical spelling or creating another record.
          const legacy = { ...sandbox, repo: { ...sandbox.repo!, org: "ReCoVeRy", repo: "RePo.git" } }
          await run(ensureCitcSandbox(user.login, legacy, admission).pipe(Effect.provideService(Hub, storage)))
          await run(authorizeCitcSandboxRead(user.login, legacy, admission).pipe(Effect.provideService(Hub, storage)))
          const forkExec = await runtime.runPromise(resolveSandboxExecution(legacy, admission))
          expect(forkExec).toEqual({ sandboxId: sandbox.id, actor: user.login, repoIds: ["recovery/repo"] })
          expect(new BoxStorageIdentity().bind(legacy, forkExec)).toBe(true)
        }
        // A running sandbox answers MCP as it answers REST: storage decides, whatever role the reader has.
        for (const [viewer, readable] of [[user, true], [{ ...user, id: "other", login: "other", role: "maintainer" as const }, false]] as const) {
          const headers = { authorization: "Bearer " + await run(signUserToken(viewer, secret)) }
          const rest = await run(handleRequest(new Request(`https://fixture/api/sandboxes/${sandbox.id}`, { headers }), deps))
          expect(rest.status).toBe(readable ? 200 : 403)
          const mcp = await run(handleRequest(new Request("https://fixture/api/mcp", { method: "POST", headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "smithers_execute", arguments: { code: `return await smithers.sandboxes.get(${JSON.stringify(sandbox.id)});` } } }) }), deps))
          const { result } = await mcp.json() as { result: { isError?: boolean } }
          expect(result.isError === true, JSON.stringify(result)).toBe(!readable)
        }
        const pending = await run(hub.requestStopSandbox(user, sandbox.id))
        await run(hub.finalizeStopSandbox(user, sandbox.id, absence(sandbox.id, pending.stopOperationId!)))
        const before = await run(storage.getSandbox(user.login, sandbox.id))
        for (const [viewer, expected] of [[user, 200], [{ ...user, id: "other", login: "other", role: "maintainer" as const }, 403]] as const) {
          const token = await run(signUserToken(viewer, secret))
          const headers = { authorization: "Bearer " + token }
          const response = await run(handleRequest(new Request(`https://fixture/api/sandboxes/${sandbox.id}`, { headers }), deps))
          expect(response.status).toBe(expected)
          const filter = kind === "empty" ? { kind } : { org: "recovery", repo: "repo" }
          const query = new URLSearchParams(filter).toString()
          const list = await run(handleRequest(new Request("https://fixture/api/sandboxes?" + query, { headers }), deps))
          expect(list.status).toBe(200)
          expect((await list.json()).sandboxes.some((row: { id: string }) => row.id === sandbox.id)).toBe(expected === 200)
          const rpc = (code: string) => run(handleCodeModeMcp(hub, deps.terminal, viewer, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "smithers_execute", arguments: { code } } }))
          const detail = await rpc(`return await smithers.sandboxes.get(${JSON.stringify(sandbox.id)});`)
          if (expected === 403) {
            expect(detail.result).toMatchObject({ isError: true })
            const deniedStop = await run(handleRequest(new Request(`https://fixture/api/sandboxes/${sandbox.id}/stop`, { method: "POST", headers }), deps))
            expect(deniedStop.status).toBe(403)
            const deniedExec = await run(handleRequest(new Request(`https://fixture/api/sandboxes/${sandbox.id}/exec`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ command: "blocked" }) }), deps))
            expect(deniedExec.status).toBe(403)
            expect((await rpc(`return await smithers.sandboxes.stop(${JSON.stringify(sandbox.id)});`)).result).toMatchObject({ isError: true })
          }
          else expect(JSON.stringify(detail.result)).toContain("recovery-required")
          const roster = await rpc(`return await smithers.sandboxes.list(${JSON.stringify(filter)});`)
          expect(JSON.stringify(roster.result).includes(sandbox.id)).toBe(expected === 200)
        }
        expect(await run(storage.getSandbox(user.login, sandbox.id))).toEqual(before)
      }
    } finally { await runtime.dispose() }
  })
  it("omits an unsafe row during one ACL transport outage while preserving unrelated rows", async () => {
    const hub = new HubCore({ store: makeMemoryHubStore(), authorizeRecoveryRead: () => Effect.fail(new HubTransportError({ status: 503, message: "Injected read outage" })) })
    const retained = await run(hub.openSandbox(user, { kind: "empty" }))
    const pending = await run(hub.requestStopSandbox(user, retained.id))
    await run(hub.finalizeStopSandbox(user, retained.id, absence(retained.id, pending.stopOperationId!)))
    const healthy = await run(hub.openSandbox(user, { kind: "empty" }))
    const omitted = Metric.withAttributes(Metric.counter("smithers_sh_recovery_read_omissions", { incremental: true }), { reason: "unavailable" })
    const before = (await run(Metric.value(omitted))).count
    const rows = await run(hub.listSandboxes(user))
    expect((await run(Metric.value(omitted))).count).toBe(before + 1)
    expect(rows.map(row => row.id)).toEqual([healthy.id])
    expect((await run(hub.getSandbox(retained.id, false))).status).toBe("recovery-required")
  })

})
