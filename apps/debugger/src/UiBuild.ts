/** Builds the UI with Vite when first enabled or when its sources or output change. */
import { createHash } from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

const debuggerRoot = fileURLToPath(new URL("..", import.meta.url))

const inputs = ["src/ui/**/*", "src/catalog/Schemas.ts", "index.html", "package.json", "tsconfig.json", "vite.config.ts"]

// Include the workspace sources imported by the browser, even when package versions stay put.
const shared = [
  "packages/smithers/ui/{package.json,design/paper.css,src/design/**/*}",
  "packages/smithers/ui/ui-styleguide/{package.json,src/**/*}",
  "pnpm-lock.yaml"
]

const digest = (root: string, patterns: string[]): string => {
  const hash = createHash("sha256")
  for (const name of fs.globSync(patterns, { cwd: root }).sort()) {
    const file = path.join(root, name)
    if (!fs.lstatSync(file).isFile()) continue
    // A delimited name and a fixed-size digest keep adjacent files unambiguous.
    hash.update(name).update("\0").update(createHash("sha256").update(fs.readFileSync(file)).digest())
  }
  return hash.digest("hex")
}

/** The directory of the built UI, building it when stale. */
export const ensure = async (app = debuggerRoot): Promise<string> => {
  const out = path.join(app, "dist", "ui")
  const marker = path.join(out, ".stamp")
  const current = digest(app, inputs) + digest(path.resolve(app, "../.."), shared)
  const stamp = () => current + ":" + digest(out, ["**/*"])
  if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === stamp()) return out
  const { build } = await import("vite")
  await build({ root: app, logLevel: "error", configFile: path.join(app, "vite.config.ts") })
  fs.writeFileSync(marker, stamp())
  return out
}
