import { build } from "esbuild"
import { Log, LogLevel, Miniflare, type Request as Outbound, Response } from "miniflare"
import { fileURLToPath } from "node:url"
import vibelang from "vibelang-unplugin/esbuild"
import type { Snapshot } from "../src/store.ts"

/** The provider request the Worker sends, as far as a stand-in needs to read it. */
export interface Wire {
  readonly model: string
  readonly instructions: string
  readonly tools?: readonly { readonly type: string }[]
  readonly tool_choice?: string
  readonly input: readonly { readonly content: readonly { readonly text: string }[] }[]
}

/** A provider stream that carries one complete text reply. */
export const reply = (text: string) =>
  new Response(
    [
      { type: "response.output_text.delta", item_id: "text", delta: text },
      { type: "response.output_text.done", item_id: "text" },
      { type: "response.completed", response: { status: "completed", output: [] } }
    ].map((row) => `data: ${JSON.stringify(row)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } }
  )

/** Bundles the Worker that `alchemy deploy` ships. */
export const bundle = async (contents = `export { default, ResearchTree } from "./worker.ts"`) => {
  const result = await build({
    stdin: { resolveDir: fileURLToPath(new URL("../src", import.meta.url)), contents },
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
  return result.outputFiles[0]!.text
}

export interface Campaign {
  readonly question: string
  readonly researchers: number
  /** Days before a settled question is searched again. Omit to only reread its sources. */
  readonly revisitDays?: number
}

/** Runs the production Worker in workerd on this machine. Every request it makes goes through `outbound`. */
export const start = async (options: Campaign & {
  readonly worker: string
  readonly apiKey?: string
  /** Where the campaign's database lives. Omit for a campaign that ends with the process. */
  readonly directory?: string
  readonly outbound: (request: Outbound) => Promise<Response>
  /** Gives up on a pass that has shown no progress for this long. Default 15 minutes, above the longest model call. */
  readonly stallMs?: number
  /** Receives the engine's log. */
  readonly log?: (line: string) => void
}) => {
  const mf = new Miniflare({
    log: new Log(LogLevel.NONE),
    handleStructuredLogs: ({ message }) => options.log?.(message),
    ...(options.directory ? { resourcePersistencePath: options.directory } : {}),
    workers: [{
      config: {
        name: "research",
        compatibilityDate: "2026-10-01",
        compatibilityFlags: ["nodejs_compat"],
        manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: options.worker } } },
        env: {
          TREES: { type: "durable-object", worker: "research", exportName: "ResearchTree" },
          TOPIC: { type: "json", value: options.question },
          CAMPAIGN: { type: "json", value: "local" },
          OPENAI_API_KEY: { type: "json", value: options.apiKey ?? "local" },
          MAX_RESEARCHERS: { type: "json", value: String(options.researchers) },
          REVISIT_DAYS: { type: "json", value: String(options.revisitDays ?? "") },
          CALL_TIMEOUT_MS: { type: "json", value: "600000" }
        },
        exports: { ResearchTree: { type: "durable-object", storage: "sqlite" } }
      },
      dev: { outboundService: { type: "fetcher", handler: options.outbound } }
    }]
  })
  const stallMs = options.stallMs ?? 15 * 60_000
  const get = (format: string) => mf.dispatchFetch(`https://research/?format=${format}`)
  const read = async () => await (await get("json")).json() as Snapshot
  return {
    mf,
    read,
    render: async (format: "html" | "md") => (await get(format)).text(),
    dispose: () => mf.dispose(),
    /**
     * Runs one pass to its end, reporting the campaign as it grows. A pass that Ctrl-C or a crash cut short resumes from
     * the campaign's own database, and counts as this one when it settles the answer.
     */
    pass: async (at: number, watch: (report: Snapshot) => void = () => {}) => {
      const settled = async () => {
        let seen = ""
        let moved = Date.now()
        for (;;) {
          const report = await read()
          watch(report)
          if (!report.active) return report
          const state = JSON.stringify([report.rounds[0], report.answers[0], report.totals])
          if (state !== seen) [seen, moved] = [state, Date.now()]
          else if (Date.now() - moved > stallMs) throw new Error("The pass stopped making progress. Run check again to resume it.")
          await new Promise((done) => setTimeout(done, 200))
        }
      }
      const before = await read()
      if (before.active) {
        const report = await settled()
        const [answer] = report.answers
        if (answer && answer.id !== before.answers[0]?.id) return { report, answer }
      }
      const worker = await mf.getWorker()
      await worker.scheduled({ scheduledTime: new Date(at), cron: "* * * * *" })
      const report = await settled()
      return { report, answer: report.answers.find((entry) => entry.run === `research-${at}`) }
    }
  }
}
