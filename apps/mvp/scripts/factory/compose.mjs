import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { filePath } from "../../../../.smithers/flows/factory/recipe.ts"
import { digest, stackPath } from "./repository.mjs"

// Check every component before asking Git to update the index. A file/directory
// transition could otherwise silently remove entries outside the proposal.
function checkPaths(git, base, files) {
  const entries = new Map()
  for (const line of git(["ls-tree", "-rzt", base]).split("\0")) {
    if (!line) continue
    const path = line.slice(line.indexOf("\t") + 1)
    const key = path.toLowerCase()
    entries.set(key, entries.has(key) ? null : { path, mode: line.slice(0, 6) })
  }
  for (const [path] of files) {
    const parts = filePath(path).split("/")
    for (let n = 1; n <= parts.length; n++) {
      const name = parts.slice(0, n).join("/")
      const key = name.toLowerCase()
      const mode = n === parts.length ? "100644" : "040000"
      const entry = entries.get(key)
      if (entries.has(key) && (entry?.path !== name || entry.mode !== mode || entry.written))
        throw new Error("Conflict with a tracked path or mode at " + name)
      entries.set(key, { path: name, mode, written: n === parts.length })
    }
  }
}

// A bare, template-free Git directory keeps the user's checkout, index,
// untracked attributes, hooks and diff configuration out of the proposal.
export function compose(repo, { manifest, evidence, artifacts }, { outputs, persist = false }) {
  const { base, edition } = evidence
  const files = [[stackPath, manifest]]
  if (outputs) for (const row of artifacts) files.push(["factory-output/" + filePath(row.output), row.body])
  const work = mkdtempSync(join(repo.dir, "compose-"))
  try {
    const env = {
      PATH: process.env.PATH,
      LC_ALL: "C",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_ATTR_NOSYSTEM: "1",
      GIT_NO_LAZY_FETCH: "1",
      GIT_OPTIONAL_LOCKS: "0"
    }
    const run = (cwd, args, input) =>
      execFileSync("git", args, {
        cwd,
        env,
        input,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"]
      })
    const objects = run(repo.root, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]).trim()
    const git = (args, input) => run(work, args, input)
    git(["init", "--quiet", "--bare", "--template=", "--object-format=" + (base.length === 64 ? "sha256" : "sha1")])
    if (persist) env.GIT_OBJECT_DIRECTORY = objects
    else env.GIT_ALTERNATE_OBJECT_DIRECTORIES = JSON.stringify(objects)
    checkPaths(git, base, files)
    git(["read-tree", base])
    const entries = files.map(
      ([path, body]) => "100644 " + git(["hash-object", "-w", "--stdin"], body).trim() + "\t" + path + "\0"
    )
    git(["update-index", "-z", "--index-info"], entries.join(""))
    const tree = git(["write-tree"]).trim()
    const result = { tree, base, edition, paths: files.map(([path]) => path) }
    if (persist) return result
    const diff = (...flags) =>
      git([
        "diff-tree",
        "-r",
        "--no-commit-id",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        ...flags,
        base,
        tree,
        "--"
      ])
    const stats = diff("--numstat", "-z")
      .split("\0")
      .filter(Boolean)
      .map((row) => {
        const [add, del, path] = row.split("\t")
        if (!result.paths.includes(path)) throw new Error("Unexpected file in Git proposal")
        return { path, added: add === "-" ? null : Number(add), removed: del === "-" ? null : Number(del) }
      })
    const patch = diff("-p", "--binary", "--full-index")
    if (patch) {
      git(["read-tree", base])
      git(["apply", "--cached", "--whitespace=nowarn", "-"], patch)
      if (git(["write-tree"]).trim() !== tree) throw new Error("Patch did not reproduce the proposed tree")
    }
    return { base, edition, request: evidence.request, outputs, stats, tree, digest: digest(patch), patch }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
