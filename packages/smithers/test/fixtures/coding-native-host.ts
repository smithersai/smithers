/** Offline provider transport for the coding guide's real CLI host. */
import { renameSync, writeFileSync } from "node:fs"
import { isMainThread } from "node:worker_threads"
import "./scripted-native-host.ts"

const compiler = process.argv[1]?.replaceAll("\\", "/").endsWith("/vibelang/bin/vibelang") === true
if (isMainThread && !compiler) {
  const [{ MockAgent }, { Effect }, { layerRebuildableRequestExecutor, platform }] = await Promise.all([
    import("@effect/platform-node/Undici"),
    import("effect"),
    import("../../src/internal/NodeControlHost.ts")
  ])

  Object.assign(platform, {
    requestExecutor: layerRebuildableRequestExecutor(Effect.acquireRelease(
      Effect.sync(() => {
        const agent = new MockAgent()
        agent.disableNetConnect()
        const answer =
          "```cell\nawait ctx.call(\"write\", {\"path\": \"index.js\", \"content\": \"export function slugify(text) { return text.toLowerCase().replace(/[^a-z0-9\\\\s-]/g, \\\"\\\").replace(/\\\\s+/g, \\\"-\\\").replace(/^-+|-+$/g, \\\"\\\") }\\n\"})\nawait ctx.call(\"write\", {\"path\": \"index.test.js\", \"content\": \"import { test } from 'node:test'; import assert from 'node:assert/strict'; import { slugify } from './index.js'; test('slugify', () => { assert.equal(slugify(' Hello, World! '), 'hello-world'); assert.equal(slugify(''), ''); });\\n\"})\nctx.done(JSON.stringify({ summary: \"Added slugify and tests.\" }))\n```"
        const stream = [
          { type: "response.output_text.delta", item_id: "msg_1", delta: answer },
          { type: "response.output_text.done", item_id: "msg_1" },
          {
            type: "response.completed",
            response: { id: "init_fixture", usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } }
          }
        ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")
        agent.get("https://api.openai.com").intercept({ method: "POST", path: "/v1/responses" })
          .reply(() => {
            const marker = process.env.SMITHERS_TEST_CODING_STARTED
            if (marker) {
              writeFileSync("index.js", "export const name = \"coding in progress\"\n")
              // The parent can read the PID as soon as the marker exists.
              writeFileSync(marker + ".tmp", String(process.pid))
              renameSync(marker + ".tmp", marker)
            }
            return {
              statusCode: 200,
              data: stream,
              responseOptions: { headers: { "content-type": "text/event-stream" } }
            }
          }).delay(process.env.SMITHERS_TEST_CODING_STARTED ? 120_000 : 1).persist()
        return agent
      }),
      (agent) => Effect.promise(() => agent.close())
    ))
  })
}
