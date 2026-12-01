import { Effect, Layer } from "effect"
import { existsSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { signUserToken } from "../worker/Auth.ts"
import { HubLive, MetadataStoreMemory, ObjectStoreMemory } from "../worker/citc/index.ts"
import { handleCitcHubHttp, mintCitcToken } from "../worker/CitcBridge.ts"
import { REDACTED_CREDENTIAL, redactCredentials } from "../worker/Redaction.ts"
import { safeReturnPath } from "../worker/Router.ts"
import { auth, makeSyntheticHub, syntheticUser } from "./CredentialTestHub.ts"

// GUI projects its actual browser source for mixed host tests. The source-only cases
// live with this fixture and run in that projection; core serves the released UI.
if (existsSync(new URL("../src/ui/App.ts", import.meta.url))) {
  const suite = new URL("../integration/CredentialVisibilityGui.ts", import.meta.url)
  await import(/* @vite-ignore */ suite.href)
}

describe("credential visibility, redaction, and request hardening", () => {
  it("keeps bearer tokens out of /api/tokens and /api/hub/token example commands and redacts terminal output", async () => {
    const synthetic = makeSyntheticHub()
    const sessionToken = await Effect.runPromise(signUserToken(syntheticUser, auth.sessionSecret))
    const headers = { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" }

    const tokenRes = await synthetic.fetchImpl("http://smithers.test/api/tokens", { method: "POST", headers })
    expect(tokenRes.status).toBe(200)
    const tokenBody = (await tokenRes.json()) as { token: string; cliAttachExample: string }
    expect(tokenBody.cliAttachExample).toContain("smithers-sh attach --url http://smithers.test")
    expect(tokenBody.cliAttachExample).not.toContain(tokenBody.token)

    const hubRes = await synthetic.fetchImpl("http://smithers.test/api/hub/token", {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    })
    expect(hubRes.status).toBe(200)
    const hubBody = (await hubRes.json()) as { token: string; mountExample: string }
    expect(hubBody.mountExample).not.toContain(hubBody.token)

    const hubToken = mintCitcToken(auth.sessionSecret, "alice")
    const output = `SFS_HUB_TOKEN=${hubToken}\nSESSION=${tokenBody.token}\nPLAIN=hello\n`
    const redacted = redactCredentials(output)
    expect(redacted).not.toContain(hubToken)
    expect(redacted).not.toContain(tokenBody.token)
    expect(redacted).toContain(`SFS_HUB_TOKEN=${REDACTED_CREDENTIAL}`)
    expect(redacted).toContain(`SESSION=${REDACTED_CREDENTIAL}`)
    expect(redacted).toContain("PLAIN=hello")
  })

  it("blocks protocol-relative open redirects and handles malformed URL encoding without 500s", async () => {
    expect(safeReturnPath("/smithersai/smithers")).toBe("/smithersai/smithers")
    expect(safeReturnPath("//evil.com/phish")).toBe("/app")
    expect(safeReturnPath("/\\evil.com/phish")).toBe("/app")
    expect(safeReturnPath("https://evil.com")).toBe("/app")
    expect(safeReturnPath("/app\r\nSet-Cookie: bad=1")).toBe("/app")

    const synthetic = makeSyntheticHub()
    const loginRes = await synthetic.fetchImpl(
      "http://smithers.test/auth/github?login=alice&returnTo=//evil.com/steal",
    )
    expect(loginRes.status).toBe(302)
    expect(loginRes.headers.get("location")).toBe("/app")

    // Malformed cookie percent-encoding must not crash with 500
    const sessionRes = await synthetic.fetchImpl("http://smithers.test/api/session", {
      headers: { cookie: "smithers_sh_session=%zz" },
    })
    expect(sessionRes.status).toBe(200)
    expect(await sessionRes.json()).toMatchObject({ authenticated: false })

    const token = await Effect.runPromise(signUserToken(syntheticUser, auth.sessionSecret))
    const authHeaders = { authorization: `Bearer ${token}` }

    // Malformed route segment encoding returns 400, not 500
    expect((await synthetic.fetchImpl("http://smithers.test/api/sandboxes/%zz", { headers: authHeaders })).status).toBe(400)
    expect((await synthetic.fetchImpl("http://smithers.test/api/repos/%zz/repo/changesets", { headers: authHeaders })).status).toBe(400)
    expect((await synthetic.fetchImpl("http://smithers.test/api/changesets/%zz/merge", { method: "POST", headers: authHeaders })).status).toBe(400)

    // CitC Hub malformed path encoding returns 400, not 500
    const citcLayer = HubLive.pipe(Layer.provide(Layer.mergeAll(MetadataStoreMemory, ObjectStoreMemory())))
    const citcRes = await Effect.runPromise(
      handleCitcHubHttp(new Request("http://smithers.test/api/hub/v1/%zz"), {
        sessionSecret: auth.sessionSecret,
        storageBackend: "memory",
      }).pipe(Effect.provide(citcLayer)),
    )
    expect(citcRes.status).toBe(400)
  })
})
