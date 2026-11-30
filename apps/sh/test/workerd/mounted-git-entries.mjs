// Run inside the guest. Read regular files and symlink targets directly from the kernel mount.
import { createHash } from "node:crypto"
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs"
import { join } from "node:path"

function walk(directory) {
  const entries = []
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      entries.push({ path, mode: "040000" }, ...walk(path))
      continue
    }
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error("Unexpected filesystem entry")
    const link = stat.isSymbolicLink()
    const bytes = link ? readlinkSync(path, { encoding: "buffer" }) : readFileSync(path)
    const sha = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex")
    entries.push({ path, mode: link ? "120000" : (stat.mode & 0o100) ? "100755" : "100644", sha })
  }
  return entries
}

console.log(JSON.stringify(walk(".")))
