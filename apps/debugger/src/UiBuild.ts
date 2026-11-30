/** Builds the UI with Vite the first time it is turned on, and again when its sources change. */
import { createHash } from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

const app = fileURLToPath(new URL("..", import.meta.url))
const out = path.join(app, "dist", "ui")

const stamp = (): string => {
  const hash = createHash("sha256")
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) visit(file)
      else hash.update(file).update(fs.readFileSync(file))
    }
  }
  visit(path.join(app, "src", "ui"))
  hash.update(fs.readFileSync(path.join(app, "src", "catalog", "Schemas.ts")))
  hash.update(fs.readFileSync(path.join(app, "index.html")))
  return hash.digest("hex")
}

/** The directory of the built UI, building it when stale. */
export const ensure = async (): Promise<string> => {
  const current = stamp()
  const marker = path.join(out, ".stamp")
  if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === current) return out
  const { build } = await import("vite")
  await build({ root: app, logLevel: "error", configFile: path.join(app, "vite.config.ts") })
  fs.writeFileSync(marker, current)
  return out
}
