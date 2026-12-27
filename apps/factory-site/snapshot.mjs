// Run manually after reviewing the exact public commit. No Git access at site build time.
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { releases } from "./explorer.mjs"

const [, , id, checkout] = process.argv
if (!Object.hasOwn(releases, id) || !checkout) throw Error("Usage: node snapshot.mjs tevm|smithers PATH")
const [, revision] = releases[id]
const git = (...args) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" })
if (git("rev-parse", "--is-shallow-repository").trim() !== "false") throw Error("Full Git history required")
const commits = {}
function latest(path) {
  const [hash, author, date, subject] = git("log", "-1", "--format=%H%x00%an%x00%cs%x00%s", revision, "--", path)
    .trimEnd()
    .split("\0")
  if (!hash) throw Error("Missing history for " + path)
  commits[hash] = { author, date, subject }
  return hash
}
const entries = git("ls-tree", "-rtlz", revision)
  .split("\0")
  .filter(Boolean)
  .map((line) => {
    const [meta, path] = line.split("\t")
    const [, kind, oid, size] = meta.split(/ +/)
    if (!/^[\w./-]+$/.test(path) || !["blob", "tree"].includes(kind)) throw Error("Unexpected tree entry")
    const entry = { path, commit: latest(path) }
    if (kind === "blob") {
      entry.bytes = Number(size)
      if (
        /^(README\.md|LICENSE|NOTICE\.md|Factory\.vibe|package\.json|(?:docs|products|prompts)\/.+\.(?:md|json))$/.test(
          path
        )
      ) {
        entry.text = git("cat-file", "blob", oid)
      }
    }
    return entry
  })
writeFileSync(
  new URL("recordings/" + id + "-tree.json", import.meta.url),
  JSON.stringify({ revision, commits, entries }, null, 2) + "\n"
)
