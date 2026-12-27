// Only committed Git branches can cross machines. Receipts contain no transport credentials or file contents.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { isAbsolute, relative, resolve } from "node:path"

const ensure = (condition, message) => {
  if (!condition) throw new Error(message)
}

function git(cwd, args, accepted = [0]) {
  const result = spawnSync("git", ["--no-optional-locks", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_ALLOW_PROTOCOL: "https:ssh:file", GIT_TERMINAL_PROMPT: "0" }
  })
  // Transport errors may embed credentials or local file names.
  ensure(accepted.includes(result.status), "Git failed. Check access, repository state and the selected revision.")
  return result.stdout.trimEnd()
}

function validateOrigin(remote) {
  ensure(typeof remote === "string" && !/[\s\x00-\x1f]/.test(remote), "Invalid origin.")
  if (isAbsolute(remote) || /^git@[\w.-]+:[\w./-]+$/.test(remote)) return
  let url
  try {
    url = new URL(remote)
  } catch {
    throw new Error("Use an absolute path, SSH or HTTPS origin.")
  }
  ensure(
    ["https:", "ssh:"].includes(url.protocol) &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (!url.username || (url.protocol === "ssh:" && url.username === "git")),
    "Use an origin without embedded credentials."
  )
}

const fingerprint = (origin) => createHash("sha256").update(origin).digest("hex")

function remoteHead(cwd, origin, branch) {
  validateOrigin(origin)
  const ref = "refs/heads/" + branch
  git(cwd, ["check-ref-format", ref])
  const lines = git(cwd, ["ls-remote", "--refs", "--", origin, ref])
  const [hash, name] = lines.split("\t")
  return name === ref ? hash : null
}

function repository(path) {
  const dir = realpathSync(path)
  ensure(realpathSync(git(dir, ["rev-parse", "--show-toplevel"])) === dir, "Select the root of a Git working tree.")
  return dir
}

function inspect(path, checkEviction = false) {
  const dir = repository(path)
  const run = (...args) => git(dir, args)
  const branch = git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"], [0, 1])
  ensure(branch && !branch.startsWith("-"), "Check out a named branch first.")
  const head = run("rev-parse", "--verify", "HEAD^{commit}")
  const origin = run("remote", "get-url", "origin")
  if (isAbsolute(origin)) {
    const fromTree = relative(dir, realpathSync(origin))
    ensure(fromTree === ".." || fromTree.startsWith("../"), "The backup must live outside this checkout.")
  }
  const remote = remoteHead(dir, origin, branch)
  const status = run(
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--ignored=matching",
    "--ignore-submodules=none"
  )
  const records = status.split("\0").filter(Boolean)
  const untracked = records.filter((s) => s.startsWith("??")).length
  const ignored = records.filter((s) => s.startsWith("!!")).length
  const changed = records.length - untracked - ignored
  const inProgress = [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-apply",
    "rebase-merge",
    "BISECT_START",
    "sequencer",
    "index.lock"
  ].some((name) => existsSync(resolve(dir, run("rev-parse", "--git-path", name))))
  const tracked = run("ls-files", "-v", "--stage", "-z").split("\0")
  const assumed = tracked.some((entry) => /^[a-z] /.test(entry))
  const sparse = tracked.some((entry) => /^S /.test(entry))
  const submodules = tracked.some((entry) => /^. 160000 /.test(entry))
  const blockers = []
  if (head !== remote) blockers.push(remote ? "remote tip differs" : "branch missing on origin")
  if (changed || untracked) blockers.push("uncommitted work")
  if (inProgress) blockers.push("operation in progress")
  if (assumed) blockers.push("assumed unchanged files")
  const ready = !blockers.length
  if (ignored) blockers.push("ignored files")
  if (sparse) blockers.push("sparse checkout")
  if (submodules) blockers.push("submodules")
  if (run("stash", "list", "--format=%H")) blockers.push("stashes")
  if (run("for-each-ref", "--format=%(refname)", "refs/tags", "refs/notes")) blockers.push("local tags or notes")
  if (existsSync(resolve(dir, ".jj"))) blockers.push("Jujutsu state")
  if (run("worktree", "list", "--porcelain").split("\nworktree ").length > 1) blockers.push("linked worktrees")
  if (run("for-each-ref", "--format=%(refname)", "refs/heads").includes("\n")) blockers.push("other local branches")
  if (checkEviction) {
    // Verify reachability from the exact backed-up tip, not all local refs. This also
    // catches reset commits kept only in a reflog or left dangling after expiry.
    const otherRefs = run("for-each-ref", "--format=%(refname)").split("\n")
    if (otherRefs.some((ref) => !ref.startsWith("refs/heads/") && !ref.startsWith("refs/remotes/origin/"))) {
      blockers.push("additional local refs")
    }
    if (
      run("--no-replace-objects", "fsck", "--connectivity-only", "--no-reflogs", "--unreachable", "--no-progress", head)
    ) {
      blockers.push("local objects outside branch history")
    }
  }
  ensure(
    head === run("rev-parse", "HEAD") && branch === run("symbolic-ref", "--short", "HEAD"),
    "Branch moved. Check again."
  )
  return {
    version: 1,
    branch,
    head,
    originId: fingerprint(origin),
    remote,
    backedUp: head === remote,
    changed,
    untracked,
    ignored,
    ready,
    blockers
  }
}

function checkPaths(paths) {
  for (const path of paths) {
    ensure(
      /^[\w.][\w./-]*$/.test(path) && !path.split("/").some((s) => !s || [".", "..", ".git"].includes(s.toLowerCase())),
      "Use relative directory names."
    )
  }
}

function hydrate(dir, paths) {
  checkPaths(paths)
  ensure(git(dir, ["config", "--bool", "core.sparseCheckout"]) === "true", "Choose a sparse working tree.")
  ensure(
    !git(dir, ["status", "--porcelain", "--ignored=matching", "--untracked-files=all", "--ignore-submodules=none"]),
    "Resolve local changes before expanding the checkout."
  )
  for (const path of paths)
    ensure(git(dir, ["cat-file", "-t", "HEAD:" + path]) === "tree", "Select an existing directory.")
  git(dir, ["sparse-checkout", "add", "--", ...paths])
  return { hydrated: paths }
}

function resume(file, origin, destination, paths) {
  checkPaths(paths)
  validateOrigin(origin)
  let receipt
  try {
    receipt = JSON.parse(readFileSync(file, "utf8"))
  } catch {
    throw new Error("Cannot read the handoff receipt.")
  }
  const { version, head, branch, originId } = receipt ?? {}
  ensure(
    version === 1 &&
      typeof head === "string" &&
      /^([a-f0-9]{40}|[a-f0-9]{64})$/.test(head) &&
      typeof branch === "string" &&
      !branch.startsWith("-") &&
      originId === fingerprint(origin),
    "Check the receipt and exact origin."
  )
  ensure(remoteHead(process.cwd(), origin, branch) === head, "The remote branch moved. Create a fresh handoff.")
  const dir = resolve(destination)
  mkdirSync(dir, { mode: 0o700 })
  git(process.cwd(), [
    "clone",
    "--no-local",
    "--no-tags",
    "--single-branch",
    "--filter=blob:none",
    "--sparse",
    "--branch",
    branch,
    "--",
    origin,
    dir
  ])
  ensure(
    git(dir, ["rev-parse", "HEAD"]) === head && git(dir, ["symbolic-ref", "--short", "HEAD"]) === branch,
    "Unexpected branch or revision. Inspect the new directory."
  )
  if (paths.length) hydrate(dir, paths)
  const report = inspect(dir)
  ensure(
    report.head === head && report.originId === originId && report.ready,
    "Origin or branch changed during resume. Inspect the new directory."
  )
  return report
}

function main([action, target, ...args]) {
  ensure(
    !["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY"].some(
      (name) => process.env[name]
    ),
    "Run outside a Git hook or overridden repository environment."
  )
  if (action === "resume" && args.length >= 2) return resume(target, args[0], args[1], args.slice(2))
  if (action === "hydrate" && args.length) return hydrate(repository(target), args)
  if (action === "handoff" && args.length === 1) {
    const { version, head, branch, originId, ready } = inspect(target)
    ensure(ready, "Uncommitted work or unverified remote. Check status before handoff.")
    const receipt = { version, head, branch, originId }
    writeFileSync(args[0], JSON.stringify(receipt) + "\n", { flag: "wx", mode: 0o600 })
    return receipt
  }
  if (target && !args.length && ["status", "check-eviction"].includes(action)) {
    const report = inspect(target, action === "check-eviction")
    if (action === "check-eviction" && report.blockers.length) process.exitCode = 2
    return report
  }
  throw new Error(
    "Use status DIR | check-eviction DIR | handoff DIR NEW_FILE | resume FILE ORIGIN NEW_DIR [PATH ...] | hydrate DIR PATH ..."
  )
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2)), null, 2))
} catch (error) {
  console.error(
    error.code ? "Check the selected paths. Use a new destination and keep existing work intact." : error.message
  )
  process.exitCode = 1
}
