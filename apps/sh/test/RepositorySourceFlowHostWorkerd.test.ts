import { describe, expect, it } from "vitest"
import { build } from "esbuild"
import { Miniflare } from "miniflare"
import vibelang from "vibelang-unplugin/esbuild"
import { fileURLToPath } from "node:url"

/** Real Cloudflare SQLite transactions and object eviction; no hosted services. */
describe.skipIf(process.env.FLOWS_WORKERD_SMOKE !== "1")("repository source host in workerd", () => {
  it("resumes pinned staging after an actual object abort", async () => {
    const result = await build({
      plugins: [vibelang()], entryPoints: [fileURLToPath(new URL("./workerd/repository-source-host.ts", import.meta.url))],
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
      expect(await second.json()).toMatchObject({ sourceCommitOid: "commit-a", gitTreeOid: "tree-a" })
      const report = await (await worker.dispatchFetch("http://fixture/report")).json() as { pins: number; enumerations: number; one: number; two: number; finalizes: number; before: string; after: string }
      expect(report.pins).toBe(1)
      expect(report.enumerations).toBe(1)
      expect(report.one).toBe(1)
      expect(report.two).toBe(2)
      expect(report.finalizes).toBe(1)
      expect(report.before).not.toBe(report.after)
      expect((await worker.dispatchFetch("http://fixture/import")).status).toBe(200)
      expect(await (await worker.dispatchFetch("http://fixture/report")).json()).toEqual(report)
    } finally { await worker.dispose() }
  }, 120_000)
})
