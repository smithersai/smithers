import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import type { User } from "../src/protocol/Schemas.ts"
import { type AuthConfig, signUserToken } from "../worker/Auth.ts"
import { deriveCitcHubSecret, handleCitcHubHttp } from "../worker/CitcBridge.ts"
import { citcErrorToStatus, Hub, HubLive, HubStorageError, MetadataStoreMemory, ObjectStore, ObjectStoreMemory, sha256Hex, verifyAuthToken } from "../worker/citc/index.ts"
import { HubCore, makeMemoryHubStore } from "../worker/HubCore.ts"
import { repositoryAdmission } from "../worker/RepositoryAdmission.ts"
import { handleRequest } from "../worker/Router.ts"

// What the public routes do with input they cannot use and with a dependency that is down. The
// hub and its storage are real. Only a named outage is injected.

const origin = "https://smithers.sh"
const user: User = { id: "gh:ada", login: "ada", avatarUrl: "", role: "user" }
const auth: AuthConfig = { sessionSecret: "request-boundary-secret", maintainerLogins: new Set(), allowDevLogin: false }
const admission = repositoryAdmission("acme/app", new Set(["ada"]))
const storage = HubLive.pipe(Layer.provideMerge(Layer.mergeAll(MetadataStoreMemory, ObjectStoreMemory())))
const session = await Effect.runPromise(signUserToken(user, auth.sessionSecret, 3600, "session"))

const site = (config: AuthConfig = auth, layer: Layer.Layer<Hub> = storage) => Effect.runPromise(Effect.gen(function* () {
  const files = yield* Hub
  const hub = new HubCore({ store: makeMemoryHubStore(), admission })
  return (path: string, init: RequestInit = {}) => Effect.runPromise(handleRequest(new Request(origin + path, init), {
    hub, auth: config,
    terminal: { exec: () => Effect.die("Unexpected command"), screen: () => Effect.die("Unexpected screen"), send: () => Effect.die("Unexpected input") },
    ws: { upgrade: () => Effect.die("Unexpected socket") },
    citc: {
      handleHttp: (request, verifiedActor) => handleCitcHubHttp(request, {
        sessionSecret: config.sessionSecret, admission, storageBackend: "memory", ...(verifiedActor ? { verifiedActor } : {}),
      }).pipe(Effect.provideService(Hub, files)),
      ensureSandbox: () => Effect.void, forkSandbox: () => Effect.void,
    },
  }))
}).pipe(Effect.provide(layer)))
type Site = Awaited<ReturnType<typeof site>>
const bearer = { authorization: "Bearer " + session, "content-type": "application/json" }
const post = async (call: Site, path: string, body: string | undefined, headers: Record<string, string> = bearer, method = "POST") => {
  const response = await call(path, { method, headers, ...(body === undefined ? {} : { body }) })
  return { status: response.status, json: await response.json() as Record<string, unknown> }
}

describe("storage token scope", () => {
  it("refuses a scope it cannot read instead of widening it to every repository", async () => {
    const call = await site()
    for (const body of ["not json", "null", "[]", "{\"repos\":[]}", "{\"repos\":null}", "{\"repos\":\"acme/app\"}", "{\"repos\":[7]}", "{\"repos\":[\"acme\"]}", "{\"repos\":[\"acme/app\",\"\"]}"]) {
      const minted = await post(call, "/api/hub/token", body)
      expect([body, minted.status, "token" in minted.json]).toEqual([body, 400, false])
    }
    const scopeOf = async (body: string | undefined) => {
      const minted = await post(call, "/api/hub/token", body)
      const verified = verifyAuthToken(deriveCitcHubSecret(auth.sessionSecret), String(minted.json["token"]), Date.now())
      if (!verified.ok) throw new Error(verified.reason)
      return verified.payload.repos
    }
    expect([await scopeOf(undefined), await scopeOf("{}"), await scopeOf("{\"repos\":[\"acme/app\"]}")]).toEqual([undefined, undefined, ["acme/app"]])
  })
})

describe("account service outage", () => {
  it("answers 503 on every signed-in route, so nobody is told they are signed out", async () => {
    const call = await site({ ...auth, chatApi: { fetch: () => Promise.reject(new Error("connection refused")) } })
    const cookie = { cookie: "better-auth.session_token=opaque" }
    for (const path of ["/api/sandboxes", "/api/hub/v1/repos"]) {
      const response = await call(path, { headers: cookie })
      expect([path, response.status, (await response.json() as { error: string }).error]).toEqual([path, 503, "session_unavailable"])
    }
    expect((await (await site())("/api/sandboxes")).status).toBe(401)
  })
})

describe("request bodies", () => {
  it("answers 400 to a body of the wrong shape on every JSON route", async () => {
    const call = await site()
    const opened = await post(call, "/api/sandboxes/open", JSON.stringify({ kind: "empty" }))
    const id = (opened.json["sandbox"] as { id: string }).id
    const routes: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
      ["/api/sandboxes/open", ["null", "{}", "{\"kind\":\"other\"}", "{\"kind\":\"repo\",\"org\":7}"]],
      ["/api/sandboxes/" + id + "/exec", ["null", "{}", "{\"command\":7}", "{\"command\":\"true\",\"timeoutMs\":\"soon\"}"]],
      ["/api/sandboxes/" + id + "/commit", ["null", "{}", "{\"sha\":7}"]],
      ["/api/sandboxes/" + id + "/fork", ["null", "{\"branch\":7}", "{not json"]],
      ["/api/changesets", ["null", "{}", "{\"sandboxId\":7}"]],
      ["/api/mcp", ["null", "[]", "{}", "{\"id\":{},\"method\":\"ping\"}"]],
      ["/api/hub/v1/repos", ["null", "[]", "7"]],
      ["/api/hub/v1/repos/acme/app/commits", ["null", "7"]],
      ["/api/hub/v1/sandboxes", ["null", "7"]],
      ["/api/hub/v1/blobs/batch", ["null", "7"]],
    ]
    for (const [path, bodies] of routes) for (const body of bodies) {
      const answer = await post(call, path, body)
      expect([path, body, answer.status]).toEqual([path, body, 400])
    }
    // No body still means the defaults.
    expect((await post(call, "/api/sandboxes/" + id + "/fork", undefined)).status).toBe(201)
  })

  it("blames the client for a bad upload and storage for a failed one", async () => {
    const bytes = "stored bytes"
    const sha = sha256Hex(new TextEncoder().encode(bytes))
    const upload = async (call: Site, hash: string, body: string) => (await post(call, "/api/hub/v1/blobs/" + hash, body, bearer, "PUT")).status
    const call = await site()
    expect([await upload(call, sha, bytes), await upload(call, sha, "other bytes")]).toEqual([201, 400])

    const failingPut = Layer.effect(ObjectStore, Effect.map(ObjectStore, (store) => ({
      ...store, put: () => Effect.fail(new HubStorageError({ operation: "objectStore.r2.put", message: "R2 is unavailable" })),
    }))).pipe(Layer.provide(ObjectStoreMemory()))
    const down = await site(auth, HubLive.pipe(Layer.provide(Layer.mergeAll(MetadataStoreMemory, failingPut))))
    expect(await upload(down, sha, bytes)).toBe(503)
    expect([undefined, "invalid_input", "payload_too_large"].map((reason) => citcErrorToStatus(new HubStorageError({
      operation: "x", message: "PAYLOAD_TOO_LARGE: only the reason decides", ...(reason === undefined ? {} : { reason: reason as "invalid_input" }),
    })))).toEqual([503, 400, 413])
  })
})

describe("Code Mode arguments", () => {
  it("resolves a repository's own default branch and refuses arguments it would otherwise guess at", async () => {
    const call = await site()
    expect((await post(call, "/api/hub/v1/repos", JSON.stringify({ org: "acme", name: "app", visibility: "public", defaultBranch: "trunk" }))).status).toBe(201)
    const execute = async (code: string) => {
      const answer = await post(call, "/api/mcp", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "smithers_execute", arguments: { code } } }))
      const result = answer.json["result"] as { readonly isError?: boolean; readonly content: ReadonlyArray<{ readonly text: string }> }
      return { failed: result.isError === true, text: result.content[0]?.text ?? "" }
    }
    const resolved = await execute("return (await smithers.citc.resolveRef('acme', 'app')).ref")
    expect([resolved.failed, (JSON.parse(resolved.text) as { result: unknown }).result]).toEqual([false, "trunk"])
    expect(await execute("return await smithers.citc.resolveRef('acme', 'missing')")).toMatchObject({ failed: true })
    for (const guess of ["citc.mintSfsToken([])", "citc.mintSfsToken('acme/app')", "citc.mintSfsToken([7])", "sandboxes.open({ kind: 'other' })", "changesets.create({ title: 'no sandbox' })"]) {
      const answer = await execute("return await smithers." + guess)
      expect([guess, answer.failed, answer.text.includes("invalid arguments")]).toEqual([guess, true, true])
    }
    expect((await execute("return typeof (await smithers.citc.mintSfsToken(['acme/app'])).token")).text).toContain("string")
  })
})

describe("browser requests from elsewhere", () => {
  it("refuses a sibling site that rides the person's cookie, and still serves clients that sent a token", async () => {
    const call = await site()
    const body = JSON.stringify({ kind: "empty" })
    const cookie = { cookie: "smithers_sh_session=" + session, "content-type": "text/plain" }
    for (const from of ["same-site", "cross-site"]) {
      const refused = await post(call, "/api/sandboxes/open", body, { ...cookie, "sec-fetch-site": from })
      expect([from, refused.status, refused.json["error"]]).toEqual([from, 403, "csrf_rejected"])
      expect((await post(call, "/api/mcp", "{\"id\":1,\"method\":\"ping\"}", { ...cookie, "sec-fetch-site": from })).status).toBe(403)
    }
    expect((await post(call, "/api/sandboxes/open", body, { ...cookie, "sec-fetch-site": "same-origin" })).status).toBe(201)
    expect((await post(call, "/api/sandboxes/open", body, { ...bearer, "sec-fetch-site": "cross-site" })).status).toBe(201)
  })

  it("asks GitHub to read a profile and nothing else", async () => {
    const call = await site({ ...auth, githubClientId: "client", githubClientSecret: "client-secret" })
    const response = await call("/auth/github", { redirect: "manual" })
    const target = new URL(response.headers.get("location") ?? "")
    expect([response.status, target.host, target.searchParams.get("scope")]).toEqual([302, "github.com", "read:user"])
  })
})
