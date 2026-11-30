import { describe, expect, it } from "vitest"
import { build } from "esbuild"
import { Miniflare } from "miniflare"
import vibelang from "vibelang-unplugin/esbuild"
import { fileURLToPath } from "node:url"

/** Real Cloudflare SQLite transactions and object eviction; no hosted services. */
describe.skipIf(process.env.FLOWS_WORKERD_SMOKE !== "1")("changeset host in workerd", () => {
  it("replays land and completes finalize after an actual object abort", async () => {
    const result = await build({
      plugins: [vibelang()], entryPoints: [fileURLToPath(new URL("./workerd/changeset-host.ts", import.meta.url))],
      bundle: true, write: false, format: "esm", platform: "browser", target: "es2022",
      conditions: ["workerd", "worker", "browser"], external: ["node:*", "cloudflare:*"], logLevel: "silent",
    })
    const worker = new Miniflare({ workers: [{ config: {
      name: "fixture", compatibilityDate: "2026-10-01", compatibilityFlags: ["nodejs_compat"],
      manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: result.outputFiles[0]!.text } } },
      env: { LOCAL: { type: "durable-object", worker: "fixture", exportName: "Local" } },
      exports: { Local: { type: "durable-object", storage: "sqlite" } },
    } }] })
    try {
      const first = await worker.dispatchFetch("http://fixture/merge")
      expect(first.status).toBeGreaterThanOrEqual(500)
      const second = await worker.dispatchFetch("http://fixture/merge")
      expect(second.status).toBe(200)
      expect(await second.json()).toMatchObject({ operationId: "land-change", landedCommitId: "landed" })
      const report = await (await worker.dispatchFetch("http://fixture/report")).json() as { lands: number; finalizes: number; before: string; after: string; conditionRefused: boolean; metadata: Array<{ k: string; value_json: string }>; rows: Array<{ run_id: string; status: string }> }
      expect(report.lands).toBe(1)
      expect(report.finalizes).toBe(2)
      expect(report.before).not.toBe(report.after)
      expect(report.conditionRefused).toBe(true)
      expect(report.metadata.map((row) => row.k)).toEqual(["main", "receipt"])
      expect(report.metadata[0]!.value_json).toBe("landed")
      expect(JSON.parse(report.metadata[1]!.value_json)).toMatchObject({ operationId: "land-change", landedCommitId: "landed" })
      expect(report.rows).toHaveLength(2)
      expect(report.rows.every((row) => row.status === "completed")).toBe(true)
    } finally { await worker.dispose() }
  }, 120_000)
})
