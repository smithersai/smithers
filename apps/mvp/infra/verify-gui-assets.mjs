// Deploy-time smoke for the GUI release using the actual site Worker and its ASSETS binding.
import assert from "node:assert/strict"
import { Miniflare } from "miniflare"
import { installWorkbench } from "./gui-build.ts"
import { bundle, COMPATIBILITY } from "../worker/test/workerd/bundle.ts"
import { siteWorkerBuild } from "./WorkerBuild.ts"
import { siteAssets } from "./SiteAssets.ts"

const directory = await installWorkbench()
const built = await bundle("worker/index.ts", siteWorkerBuild.input)
const modules = Object.fromEntries(built.map(file => [file.fileName, file.type === "chunk"
  ? { type: "esm", contents: file.code }
  : { type: "wasm", contents: Buffer.from(file.source) }]))
const worker = new Miniflare({ workers: [{ config: {
  name: "smithers-mvp", compatibilityDate: COMPATIBILITY.date, compatibilityFlags: COMPATIBILITY.flags,
  manifest: { mainModule: "worker.js", modules },
  env: { ASSETS: { type: "assets" } },
  assets: { directory, hasUserWorker: true, ...siteAssets },
} }] })
try {
  const get = path => worker.dispatchFetch(new URL(path, "https://smithers.test"))
  for (const path of ["/", "/app"]) {
    const page = await get(path)
    assert.equal(page.status, 200, path)
    const html = await page.text()
    const script = html.match(/<script[^>]+src="(\/assets\/[^"]+\.js)"/)?.[1]
    assert.ok(script, `Missing GUI entry in ${path}`)
    const asset = await get(script)
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get("content-type"), /javascript/)
    assert.ok((await asset.text()).length)
  }
  for (const path of ["/sw.js", "/manifest.webmanifest", "/version.json"]) {
    const response = await get(path)
    assert.equal(response.status, 200, path)
    assert.ok((await response.text()).length)
  }
  const absent = await get("/assets/missing-release-asset.js")
  assert.equal(absent.status, 404)
  await absent.text()
  console.log("The workbench Worker served the GUI release and preserved missing-asset routing.")
} finally {
  await worker.dispose()
}
