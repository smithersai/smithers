// Refresh the downloadable artwork after changes to the shared SVGs.
// Run with Node, librsvg (rsvg-convert) and Info-ZIP. Site builds use the checked-in exports.
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const artwork = resolve(import.meta.dirname, "../../../packages/smithers/ui/design/logos")
const output = resolve(import.meta.dirname, "../public/brand-assets")
const kit = mkdtempSync(join(tmpdir(), "smithers-brand-"))
mkdirSync(output, { recursive: true })
try {
  for (const role of ["primary", "secondary"]) {
    for (const mode of ["light", "dark"]) {
      for (const [source, variant, width] of [["mark", "symbol", 1024], ["Smithers", "wordmark", 1680]]) {
        const stem = ["smithers", variant, role, mode].join("-")
        const svg = join(kit, stem + ".svg")
        copyFileSync(join(artwork, role, source + "-" + mode + ".svg"), svg)
        execFileSync("rsvg-convert", ["--width", String(width), "--output", join(kit, stem + ".png"), svg])
      }
      copyFileSync(join(artwork, role, "tab-" + mode + ".svg"), join(kit, "smithers-compact-" + role + "-" + mode + ".svg"))
    }
  }
  copyFileSync(join(artwork, "Geist-LICENSE.txt"), join(kit, "Geist-LICENSE.txt"))
  const files = readdirSync(kit).sort()
  for (const file of files) {
    const path = join(kit, file)
    // Keep the archive reproducible across build dates.
    utimesSync(path, 946684800, 946684800)
    if (!file.endsWith(".txt")) copyFileSync(path, join(output, file))
  }
  execFileSync("zip", ["-Xq", "smithers-logos.zip", ...files], { cwd: kit, env: { ...process.env, TZ: "UTC" } })
  copyFileSync(join(kit, "smithers-logos.zip"), join(output, "smithers-logos.zip"))
} finally {
  rmSync(kit, { recursive: true, force: true })
}
