import { execFileSync } from "node:child_process"
import { copyFileSync, mkdtempSync, rmSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { cardDownloads } from "./brand.mjs"

// Stage a fresh archive so renamed or unlisted cards cannot survive an update.
export function writeCardKit() {
  const root = resolve(import.meta.dirname, "../public")
  const dir = mkdtempSync(join(tmpdir(), "smithers-cards-"))
  const zip = "smithers-social-cards.zip"
  try {
    for (const { path, filename } of cardDownloads) {
      const file = join(dir, filename)
      copyFileSync(join(root, path), file)
      utimesSync(file, 946684800, 946684800)
    }
    execFileSync("zip", ["-Xq", zip, ...cardDownloads.map(card => card.filename).sort()], {
      cwd: dir, env: { ...process.env, TZ: "UTC" },
    })
    copyFileSync(join(dir, zip), join(root, "brand-assets", zip))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
