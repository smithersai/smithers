import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { expect, it, type TestContext } from "vitest"
import { ensure } from "../src/UiBuild.ts"

const fixture = ({ onTestFinished }: TestContext) => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "debugger-ui-"))
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }))
  const app = path.join(root, "apps/debugger")
  const builds = path.join(root, "builds.log")
  const shared = path.join(root, "packages/smithers/ui/design/paper.css")
  fs.mkdirSync(path.dirname(shared), { recursive: true })
  fs.mkdirSync(path.join(app, "src/ui"), { recursive: true })
  fs.mkdirSync(path.join(app, "src/catalog"), { recursive: true })
  fs.writeFileSync(path.join(app, "package.json"), '{"type":"module"}')
  fs.writeFileSync(path.join(app, "index.html"), `<!doctype html>
    <html>
      <head><title>Debugger</title></head>
      <body><div id="root"></div><script type="module" src="/src/ui/main.ts"></script></body>
    </html>`)
  fs.writeFileSync(path.join(app, "src/catalog/Schemas.ts"), 'export const label = "Run details"')
  fs.writeFileSync(path.join(app, "src/ui/main.ts"), `
    import "../../../../packages/smithers/ui/design/paper.css"
    import { label } from "../catalog/Schemas.ts"
    document.getElementById("root")!.textContent = label
  `)
  fs.writeFileSync(shared, "body { padding: 13px }")
  const configure = (title: string) => fs.writeFileSync(path.join(app, "vite.config.ts"), `
    import { appendFileSync } from "node:fs"
    export default {
      build: { outDir: "dist/ui", emptyOutDir: true },
      plugins: [{
        name: "debugger-title",
        transformIndexHtml(html) {
          appendFileSync(${JSON.stringify(builds)}, "+")
          return html.replace("Debugger", ${JSON.stringify(title)})
        }
      }]
    }
  `)
  configure("First build")
  const open = async () => {
    const out = await ensure(app)
    const index = path.join(out, "index.html")
    const html = fs.readFileSync(index, "utf8")
    const asset = (pattern: RegExp) => {
      const file = html.match(pattern)?.[1]
      if (!file) throw new Error(`Missing asset in ${html}`)
      return path.join(out, file)
    }
    return { index, html, js: asset(/src="\/(assets\/[^"]+\.js)"/), css: asset(/href="\/(assets\/[^"]+\.css)"/) }
  }
  return { open, configure, shared, builds, app }
}

it("reuses an intact debugger build and refreshes it after config or shared style changes", async (context) => {
  const { open, configure, shared, builds, app } = fixture(context)
  const first = await open()
  expect(first.html).toContain("<title>First build</title>")
  expect(fs.readFileSync(first.css, "utf8")).toContain("13px")
  expect(await open()).toEqual(first)
  expect(fs.readFileSync(builds, "utf8")).toBe("+")

  configure("Updated debugger")
  expect((await open()).html).toContain("<title>Updated debugger</title>")
  fs.writeFileSync(shared, "body { padding: 17px }")
  expect(fs.readFileSync((await open()).css, "utf8")).toContain("17px")

  fs.writeFileSync(path.join(app, "src/catalog/Schemas.ts"), 'export const label = "Action details"')
  expect(fs.readFileSync((await open()).js, "utf8")).toContain("Action details")
  fs.writeFileSync(path.join(app, "src/ui/main.ts"), `
    import "../../../../packages/smithers/ui/design/paper.css"
    document.title = "Refreshed debugger"
  `)
  expect(fs.readFileSync((await open()).js, "utf8")).toContain("Refreshed debugger")
})

it("repairs missing HTML, missing JavaScript and damaged CSS on the next UI visit", async (context) => {
  const { open } = fixture(context)
  const first = await open()
  const js = fs.readFileSync(first.js, "utf8")
  const css = fs.readFileSync(first.css, "utf8")
  expect(js).toContain("Run details")
  expect(css).toContain("13px")
  fs.unlinkSync(first.js)
  const restored = await open()
  expect(fs.readFileSync(restored.js, "utf8")).toBe(js)
  fs.writeFileSync(restored.css, css.replace("13px", "99px"))
  const repaired = await open()
  expect(fs.readFileSync(repaired.css, "utf8")).toBe(css)
  fs.unlinkSync(repaired.index)
  expect((await open()).html).toBe(first.html)
})

it("leaves a failed refresh retryable and picks up a corrected config", async (context) => {
  const { app, open, configure, builds } = fixture(context)
  await open()
  fs.writeFileSync(path.join(app, "vite.config.ts"), 'throw new Error("Invalid debugger build")')
  await expect(open()).rejects.toThrow("Invalid debugger build")
  configure("Repaired debugger")
  expect((await open()).html).toContain("<title>Repaired debugger</title>")
  expect(fs.readFileSync(builds, "utf8")).toBe("++")
})
