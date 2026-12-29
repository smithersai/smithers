import assert from "node:assert/strict"
import { join } from "node:path"
import { build } from "esbuild"
import { credentials } from "./issuer.fixture.mjs"
import { Miniflare, convertV4MiniflareOptions, Response as WorkerResponse } from "miniflare"
import { issuer, metadataPath } from "./oauth.mjs"

// The Worker, Durable Objects, assets and WebSockets are real. Only the
// issuer's public key response is local. No account or external login is needed.
export async function startGrove() {
  const { key, issue } = await credentials()
  const bundle = await build({
    entryPoints: [join(import.meta.dirname, "worker.mjs")], bundle: true, write: false,
    format: "esm", platform: "browser", external: ["cloudflare:workers"]
  })
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: "2026-11-01",
    assets: { routerConfig: { has_user_worker: true }, directory: join(import.meta.dirname, "dist") },
    durableObjects: { GROVE_SESSIONS: { className: "GroveSession", useSQLite: true } },
    ratelimits: {
      MCP_LIMIT: { namespace_id: "71031", simple: { limit: 240, period: 60 } },
      SESSION_LIMIT: { namespace_id: "71032", simple: { limit: 30, period: 60 } }
    },
    outboundService(request) {
      assert.equal(request.url, issuer + "/oauth2/jwks")
      return WorkerResponse.json({ keys: [key] })
    }
  }))
  const { origin } = await mf.ready
  async function rpc(method, params, token, status = 200) {
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }
    if (token) headers.Authorization = "Bearer " + token
    const response = await fetch(origin + "/mcp", {
      method: "POST", headers, redirect: "error", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
    })
    if (response.status === 500) throw Error((await response.text()).split("\n")[0].slice(0, 154))
    assert.equal(response.status, status, method)
    if (status === 401) assert.ok(response.headers.get("WWW-Authenticate").includes(metadataPath))
    const body = await response.json()
    return body.result?.structuredContent ?? body.result ?? body.error
  }
  return { origin, issue, rpc, close: () => mf.dispose() }
}
