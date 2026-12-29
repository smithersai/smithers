// Run after a real installation. Help and version checks alone don't exercise the bundled HTTP client.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

if (process.argv.length !== 3) throw Error("Usage: node smoke-terminal.mjs ~/.smthrs/bin/smthrs")
const command = resolve(process.argv[2])
const home = await mkdtemp(join(tmpdir(), "smthrs-smoke-"))
const key = "sk-synthetic-local-terminal-check"
let requests = 0
const server = createServer((request, response) => {
  request.resume()
  if (request.headers.authorization !== "Bearer " + key) return response.writeHead(401).end()
  if (request.url === "/v1/models") {
    return response.writeHead(200, { "Content-Type": "application/json" }).end('{"object":"list","data":[]}')
  }
  if (request.url !== "/v1/chat/completions") return response.writeHead(404).end()
  requests++
  const chunk = (delta, finish_reason) => "data: " + JSON.stringify({
    id: "local", object: "chat.completion.chunk", created: 0, model: "local",
    choices: [{ index: 0, delta, finish_reason }],
    ...(finish_reason && { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
  }) + "\n\n"
  response.writeHead(200, { "Content-Type": "text/event-stream" })
  response.write(chunk({ role: "assistant", content: '```cell\nctx.done("Local reply received.")\n```' }, null))
  response.end(chunk({}, "stop") + "data: [DONE]\n\n")
})

try {
  await promisify(server.listen.bind(server))(0, "127.0.0.1")
  for (const [name, args, settings] of [
    ["explicit model", ["tui", "--approve", "deny", "--model", "openai:local-test", "-p", "Check the installation."], {}],
    ["print shortcut", ["-p", "Check math.js"], { SMITHERS_TUI_WORKER_SEAT: "openai:local-test" }]
  ]) {
    const before = requests
    const { stdout } = await promisify(execFile)(command, args, {
      cwd: home,
      timeout: 120_000,
      env: {
        HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", SMITHERS_DISABLE_SYSTEM_KEYRING: "1",
        OPENAI_API_KEY: key, SMITHERS_OPENAI_COMPATIBLE_BASE_URL: "http://127.0.0.1:" + server.address().port,
        ...settings
      }
    })
    assert.ok(requests > before)
    assert.match(stdout, /Local reply received\./)
    console.log("Installed terminal received a reply from the local model fixture (" + name + ").")
  }
} finally {
  server.close()
  await rm(home, { recursive: true, force: true })
}
