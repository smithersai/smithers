/** Builds the UI with Vite the first time it is turned on, and again when anything it is built from changes. */
import { createHash } from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

const app = fileURLToPath(new URL("..", import.meta.url))

/** The packages whose code or styles end up in the page. */
const bundled = ["@effect/ui", "@smthrs/ui", "@smthrs/ui-styleguide", "effect", "vite"] as const

/** Names one build by its sources, its settings and the installed packages it bundles. */
export const stampOf = (root: string, packages: ReadonlyArray<string>): string => {
  const hash = createHash("sha256")
  const visit = (file: string, name: string) => {
    if (!fs.existsSync(file)) return
    if (!fs.statSync(file).isDirectory()) {
      hash.update(name).update("\0").update(fs.readFileSync(file)).update("\0")
      return
    }
    for (const entry of fs.readdirSync(file).sort()) if (entry !== "node_modules") visit(path.join(file, entry), `${name}/${entry}`)
  }
  for (const file of ["src/ui", "src/catalog/Schemas.ts", "index.html", "vite.config.ts", "package.json"]) visit(path.join(root, file), file)
  for (const name of packages) {
    const directory = path.join(root, "node_modules", name)
    if (!fs.existsSync(directory)) continue
    // The real path names an installed version. A workspace package keeps its path, so its sources count too.
    const real = fs.realpathSync(directory)
    hash.update(`${name}\0${path.relative(root, real)}\0`)
    if (!real.includes(`${path.sep}node_modules${path.sep}`)) visit(path.join(real, "src"), name)
    visit(path.join(real, "package.json"), `${name}/package.json`)
  }
  return hash.digest("hex").slice(0, 16)
}

const build = async (): Promise<string> => {
  const out = path.join(app, "dist", `ui-${stampOf(app, bundled)}`)
  if (fs.existsSync(out)) return out
  // Built beside its place and moved in whole: a crash or a second process never leaves half a page.
  const staged = `${out}.${process.pid}`
  try {
    const vite = await import("vite")
    await vite.build({ root: app, logLevel: "error", configFile: path.join(app, "vite.config.ts"), build: { outDir: staged } })
    fs.renameSync(staged, out)
  } catch (error) {
    // Another process finished the same build first.
    if (!fs.existsSync(out)) throw error
  } finally {
    fs.rmSync(staged, { force: true, recursive: true })
  }
  return out
}

let building: Promise<string> | undefined

/** The directory of the built UI, building it when there is none for these sources. Callers share one build. */
export const ensure = (): Promise<string> =>
  building ??= build().finally(() => {
    building = undefined
  })
