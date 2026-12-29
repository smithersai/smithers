// This exact function is included in the prompt. No environment, file or clipboard access.
export async function pairGrove(origin, invite) {
  const key = invite.split("-")[0] + "." + crypto.randomUUID().replaceAll("-", "")
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer " + key }
  const post = (path, body) => fetch(origin + path, { method: "POST", redirect: "error", headers, body: JSON.stringify(body) })
  const request = await post("/api/pair", { invite })
  if (!request.ok) throw Error("Reopen Connect agent and choose New invite.")
  const { code } = await request.json()
  let id = 0
  async function call(name = "get_grove_state", args = {}) {
    const r = await post("/mcp", { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } })
    if (r.status === 202) return { pending: true }
    if (!r.ok) throw Error("Grove request failed (" + r.status + ").")
    const reply = await r.json()
    return reply.result?.structuredContent ?? reply.error
  }
  async function wait() {
    for (let i = 0; i < 8; i++) {
      const result = await call()
      if (!result.pending) return result
      await new Promise(done => setTimeout(done, 2000))
    }
    return { pending: true }
  }
  return { code, call, wait }
}
