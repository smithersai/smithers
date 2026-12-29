import { build } from "esbuild"
import { Miniflare, Response } from "miniflare"
import assert from "node:assert/strict"
import { test } from "node:test"
import { setTimeout as pause } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import vibelang from "vibelang-unplugin/esbuild"
import type { Tree } from "../src/tree.ts"

interface Wire {
  model: string
  instructions: string
  tools?: readonly { type: string }[]
  tool_choice?: string
  input: { content: { text: string }[] }[]
}

interface Snapshot {
  active: boolean
  tree: Tree | null
  findings: { claim: string; url: string; score: number; sightings: number }[]
  rounds: { stage: string; received: number; failed: number }[]
  answer: unknown
  answers: { run: string; outcome: string; searched: number }[]
}

// Fixed model transcripts at the network boundary. The worker, provider codec, ModelStep,
// scheduler admission, engine, SQLite and Durable Object alarms run unmodified.
const stream = (output: unknown) =>
  new Response(
    [
      { type: "response.output_text.delta", item_id: "text", delta: JSON.stringify(output) },
      { type: "response.output_text.done", item_id: "text" },
      { type: "response.completed", response: { status: "completed", output: [] } }
    ].map((row) => "data: " + JSON.stringify(row) + "\n\n").join(""),
    {
      headers: { "content-type": "text/event-stream" }
    }
  )

test("Cloudflare cron admits once, streams rankings and synthesizes closed children back into their parent", {
  timeout: 120_000
}, async (t) => {
  const bundle = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
      contents: `
        import worker, { ResearchTree as ProductionTree } from "./worker.ts"
        export default worker
        export class ResearchTree extends ProductionTree {
          async fetch(request) {
            if (new URL(request.url).pathname === "/reset") {
              await this.state.storage.sync()
              this.state.abort("simulated eviction during a search")
            }
            return super.fetch(request)
          }
        }`
    },
    plugins: [vibelang()],
    format: "esm",
    write: false,
    bundle: true,
    minify: true,
    target: "es2022",
    platform: "browser",
    conditions: ["workerd", "worker", "browser"],
    external: ["node:*", "cloudflare:*"],
    logLevel: "silent"
  })
  const requests: Wire[] = []
  const hold = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  let invalidPlan = true
  let invalidReview = true
  let plans = 0
  const reviews: number[] = []
  const transcript = async (body: Wire) => {
    requests.push(body)
    const { index, input } = JSON.parse(body.input[0]!.content[0]!.text)
    if (body.instructions.includes("Design a direct")) {
      if (invalidPlan) {
        invalidPlan = false
        return stream({ briefs: [] })
      }
      if (plans === 1 && !input.replaceRepeated) {
        return stream({ briefs: Array.from({ length: 10 }, (_, i) => `Pass 1 question ${i}`) })
      }
      plans++
      return stream({ briefs: Array.from({ length: plans === 1 ? 10 : 11 }, (_, i) => `Pass ${plans} question ${i}`) })
    }
    if (body.tools) {
      if (index === 49) {
        arrived.resolve()
        await hold.promise
        return stream({ findings: [{ url: "invalid" }] })
      }
      return stream({
        findings: [{ url: "not a citation" }, {
          url: `https://example.org/${index}?utm_source=campaign`,
          claim: `Observation ${index}`,
          strength: 4,
          relevance: index === 4 ? 5 : 1,
          evidence: "Documented in the example."
        }]
      })
    }
    if (invalidReview) {
      invalidReview = false
      return stream({ summary: "Missing decision" })
    }
    reviews.push(index)
    const branch = plans === 1
    return stream({
      summary: branch
        ? "Root summary [1] [9999]"
        : index === 1
        ? "Child summary"
        : input.children[0].summary + " integrated",
      reason: "Evidence reviewed",
      priority: 4,
      decision: branch ? "branch" : "finish",
      children: branch ? [{ question: "Research competition", priority: 5 }] : []
    })
  }

  const mf = new Miniflare({
    workers: [{
      config: {
        name: "research",
        compatibilityDate: "2026-10-01",
        compatibilityFlags: ["nodejs_compat"],
        manifest: {
          mainModule: "worker.js",
          modules: { "worker.js": { type: "esm", contents: bundle.outputFiles[0]!.text } }
        },
        env: {
          TREES: { type: "durable-object", worker: "research", exportName: "ResearchTree" },
          TOPIC: { type: "json", value: "Smithers Factory" },
          CAMPAIGN: { type: "json", value: "factory" },
          OPENAI_API_KEY: { type: "json", value: "fixture" },
          MAX_RESEARCHERS: { type: "json", value: "100" }
        },
        exports: { ResearchTree: { type: "durable-object", storage: "sqlite" } }
      },
      dev: {
        outboundService: { type: "fetcher", handler: async (request) => transcript(await request.json() as Wire) }
      }
    }]
  })
  t.after(() => mf.dispose())
  const read = async () => (await (await mf.dispatchFetch("https://research/")).json()) as Snapshot
  const completed = async (round: number) => {
    const until = Date.now() + 35_000
    for (;;) {
      const data = await read()
      if (!data.active && data.tree?.round === round) return data
      if (Date.now() > until) assert.fail(JSON.stringify({ rounds: data.rounds, requests: requests.length }))
      await pause(100)
    }
  }
  assert.equal((await read()).tree, null)
  assert.equal((await mf.dispatchFetch("https://research/tick/99", { method: "POST" })).status, 404)
  const scheduler = await mf.getWorker()
  const tick = (scheduledTime: number) =>
    scheduler.scheduled({ scheduledTime: new Date(scheduledTime), cron: "0 * * * *" })
  await tick(500)
  const refused = await completed(0)
  assert.equal(refused.rounds[0]?.stage, "plan-invalid")
  assert.equal(refused.tree?.leads[0]?.passes, 0)
  await tick(1000)
  await tick(1000)
  await arrived.promise
  let progress = await read()
  const deadline = Date.now() + 15_000
  while (progress.rounds[0]?.received !== 49 && Date.now() < deadline) {
    await pause(50)
    progress = await read()
  }
  assert.equal(progress.rounds[0]?.received, 49)
  assert.equal(progress.active, true)
  assert.equal(progress.tree?.round, 0)
  assert.ok(progress.findings.length > 0)
  assert.equal(progress.findings[0]?.score, 92)
  await tick(1500)
  // Only the interrupted, unsealed call should be issued again.
  const trees = await mf.getDurableObjectNamespace("TREES")
  await assert.rejects(trees.get(trees.idFromName("factory")).fetch("https://tree/reset"))
  hold.resolve()
  const pending = await completed(0)
  assert.equal(pending.rounds[0]?.stage, "synthesize-invalid")
  assert.equal(pending.findings.length, 49)
  await tick(1500)
  await tick(1700)
  const first = await completed(1)
  assert.equal(first.tree?.leads[0]?.summary, "Root summary [1]")
  assert.equal(first.tree?.leads[0]?.status, "waiting")
  assert.equal(first.rounds[0]?.received, 50)
  assert.equal(first.rounds[0]?.failed, 1)
  assert.equal(first.findings.length, 49)
  assert.equal(first.findings[0]?.claim, "Observation 4")
  assert.equal(first.findings[0]?.url, "https://example.org/4")
  await mf.unsafeEvictDurableObject("research", "ResearchTree", { name: "factory" })
  assert.deepEqual((await read()).tree, first.tree)
  await tick(2000)
  const second = await completed(2)
  assert.equal(second.findings.length, 54)
  assert.equal(second.rounds[0]?.received, 55)
  assert.equal(second.findings[0]?.sightings, 2)
  assert.equal(second.tree?.leads[0]?.summary, "Child summary integrated")
  assert.equal(second.tree?.leads[0]?.status, "finished")
  assert.deepEqual(reviews, [0, 1, 0])
  await tick(3000)
  // A closed question still rereads its sources. It has none to reread here, so the pass costs nothing.
  const closed = async (): Promise<Snapshot> => {
    const data = await read()
    if (!data.active && data.answers[0]?.run === "research-3000") return data
    await pause(50)
    return closed()
  }
  const last = await closed()
  assert.deepEqual([last.answers[0]?.outcome, last.answers[0]?.searched, last.answer], ["unsupported", 0, null])
  assert.equal(requests.length, 114)
  const searches = requests.filter((r) => r.tools)
  assert.equal(new Set(searches.map((r) => r.input[0]?.content[0]?.text)).size, 105)
  const childPlan = requests.filter((r) => r.instructions.includes("Design a direct"))[2]!
  assert.match(childPlan.input[0]!.content[0]!.text, /Observation 4/)
  assert.match(childPlan.input[0]!.content[0]!.text, /Root summary/)
  assert.ok(requests.some((r) => r.input[0]?.content[0]?.text.includes("replaceRepeated")))
  assert.equal(
    requests.filter((r) =>
      r.model === "gpt-6-luna" && r.tools?.[0]?.type === "web_search" &&
      r.tool_choice === "required"
    ).length,
    106
  )
  assert.equal(requests.filter((r) => r.model === "gpt-6.2-astra").length, 8)
})
