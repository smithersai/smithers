import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { proposalStatus } from "../../plugins/factory/src/production/proposal.ts"
import { compose } from "./compose.mjs"
import { reconstruct } from "./reconstruct.mjs"
import { digest, stackPath } from "./repository.mjs"
import { seed } from "./store.mjs"

const recipe = ({ rev, order, author, at, base, ...spec }) => spec
/** What a manifest asks for, whatever its layout or annotations. */
const rulesOf = (manifest) => digest(JSON.stringify(seed(JSON.parse(manifest)).map(recipe)))
/** Whether this workspace handed out the recipe Git tracks. One it cannot read is someone else's. */
function handedOut(app, tree) {
  if (!tree.files.has(stackPath)) return false
  try {
    return app.issued(rulesOf(tree.read(stackPath)))
  } catch {
    return false
  }
}

function manifestFor(tree, changes) {
  const original = tree.files.has(stackPath) ? tree.read(stackPath) : null
  const source = original ? JSON.parse(original) : { version: 1, changes: [] }
  const known = seed(source)
  const specs = changes.map(recipe)
  if (original && isDeepStrictEqual(known.map(recipe), specs)) return original
  const past = new Map(known.map((row, i) => [row.id, source.changes[i]]))
  if (known.some((old) => !specs.some((spec) => spec.id === old.id)))
    throw new Error("This stack omits tracked rules. Start from the current Git recipe.")
  // Preserve repository annotations that are not executable fields.
  const rows = specs.map((spec) => ({ ...past.get(spec.id), ...spec }))
  const next = { ...source, changes: rows }
  if (!isDeepStrictEqual(seed(next).map(recipe), specs))
    throw new Error("The proposed manifest changes tracked requirements. Review the Git recipe first.")
  const text = JSON.stringify(next, null, 2) + "\n"
  if (Buffer.byteLength(text) > 524288) throw new Error("Recipe exceeds the 512 KiB input limit")
  return text
}

function checked(app, snapshot, { preview = false, portable = false } = {}) {
  const { base, edition, runs, changes, artifacts } = snapshot
  const run = runs[0]
  const status = proposalStatus(snapshot)
  if (
    !(preview ? status.verified : status.accepted) ||
    artifacts.length !== changes.length ||
    artifacts.some(
      (row, i) =>
        row.output !== changes[i].output ||
        row.id !== changes[i].id ||
        row.rev !== changes[i].rev ||
        typeof row.body !== "string" ||
        digest(row.body) !== row.digest
    )
  ) {
    throw new Error(
      preview
        ? "Run the current stack and pass CI before comparing files"
        : "Verify and accept every current output before export"
    )
  }
  const seals = new Map()
  for (const [index, change] of changes.entries()) {
    const { seal, input, digest: hash } = artifacts[index]
    const parents = (change.needs ?? []).map((key) => seals.get(key))
    if (seal !== digest(JSON.stringify([change, base, run.toolchain, parents, input, hash])))
      throw new Error("Review evidence changed. Rebuild before exporting.")
    seals.set(change.id, seal)
  }
  const tree = app.repo.snapshot(base)
  if (
    !portable &&
    app.seedBase !== base &&
    app.repo.snapshot(app.seedBase).files.get(stackPath)?.oid !== tree.files.get(stackPath)?.oid &&
    // A patch from this workspace landed. Any other change to the tracked recipe is someone else's.
    !handedOut(app, tree)
  )
    throw new Error("The tracked recipe changed since this workspace opened. Review it in a fresh checkout.")
  const manifest = portable
    ? JSON.stringify({ version: 1, changes: changes.map(recipe) }, null, 2) + "\n"
    : manifestFor(tree, changes)
  const evidence = {
    base,
    edition,
    request: run.request,
    toolchain: run.toolchain,
    ci: run.ci,
    ...(run.proof ? { proof: run.proof } : {}),
    outputs: artifacts.map(({ id, output, digest, rev, seal }) => ({ id, output, digest, rev, seal }))
  }
  const rebuilt = reconstruct(app.repo, tree, changes, artifacts)
  if (rebuilt?.actual !== run.proof?.actual) throw new Error("Reconstruction evidence changed")
  return { manifest, evidence, artifacts, rebuilt }
}

/** Destination must be new. Never write through an existing user's directory. */
export function exportStack(app, destination) {
  if (!destination) throw new Error("Choose a new output directory")
  const { manifest, evidence, artifacts, rebuilt } = checked(app, app.snapshot(), { portable: true })
  const path = resolve(destination)
  mkdirSync(path, { mode: 0o700 })
  try {
    writeFileSync(join(path, "stack.json"), manifest, { flag: "wx" })
    for (const item of artifacts) {
      const file = join(path, "files", item.output)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, item.body, { flag: "wx" })
    }
    for (const item of rebuilt?.files ?? []) {
      const file = join(path, "reconstructed", item.path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, item.body, { flag: "wx" })
    }
    writeFileSync(join(path, "evidence.json"), JSON.stringify(evidence, null, 2) + "\n", { flag: "wx" })
    return { path, ...evidence }
  } catch (error) {
    rmSync(path, { recursive: true, force: true })
    throw error
  }
}

/** Construct an unreferenced Git tree. No checkout, commit, branch movement or user index writes. */
export function tree(app) {
  const snapshot = app.snapshot()
  if (snapshot.changes.length === 0) {
    const base = snapshot.base
    const tree = execFileSync("git", ["-C", app.repo.root, "rev-parse", base + "^{tree}"], { encoding: "utf8" }).trim()
    return { tree, base, edition: snapshot.edition, paths: [] }
  }
  const ready = checked(app, snapshot)
  const result = compose(app.repo, ready, { outputs: true, persist: true })
  app.issue(rulesOf(ready.manifest))
  return result
}

function assertCurrent(snapshot, expected) {
  if (expected.edition !== snapshot.edition || expected.request !== snapshot.runs[0]?.request)
    throw new Error("This comparison is stale. Reopen Files changed.")
}

/** Pin both the build and selected file set. Regenerate and recheck on every download. */
export function proposal(app, expected, download = false) {
  if (typeof expected.outputs !== "boolean") throw new Error("Choose which files to include")
  const snapshot = app.snapshot()
  assertCurrent(snapshot, expected)
  const ready = checked(app, snapshot, { preview: !download })
  const result = compose(app.repo, ready, { outputs: expected.outputs })
  const current = app.snapshot()
  assertCurrent(current, expected)
  const { accepted, pending } = proposalStatus(current)
  if (download) {
    if (!accepted || result.digest !== expected.digest) throw new Error("The patch changed. Compare files again.")
    if (!result.patch) throw new Error("No files changed")
    app.issue(rulesOf(ready.manifest))
    return result
  }
  const { patch, ...summary } = result
  // Never send the patch download through the preview endpoint.
  const hunks = patch.split(/^diff --git /m).slice(1)
  if (hunks.length !== result.stats.length) throw new Error("Unable to match the changed files to their diffs")
  const files = result.stats.map((stat, i) => {
    const hunk = hunks[i]
    const start = hunk.indexOf("\n@@ ")
    const body = start < 0 ? "" : hunk.slice(start + 1, -1)
    const lines = body ? body.slice(0, 32768).split("\n").slice(0, 200) : []
    return { ...stat, lines, truncated: lines.join("\n").length < body.length }
  })
  return { ...summary, files, accepted, pending }
}

/** Maintainer feed. Excludes file bodies, specs, error details and host paths. */
export function feed(app) {
  const { base, edition, runs, changes, artifacts } = app.snapshot()
  const run = runs[0]?.edition === edition ? runs[0] : null
  const body = {
    base,
    edition,
    state: run?.state ?? "Draft",
    ms: run?.ms ?? 0,
    reused: run?.reused ?? 0,
    changes: changes.map(({ id, title, rev, output }, i) => ({
      id,
      title,
      rev,
      output,
      state: artifacts[i].state,
      digest: artifacts[i].digest ?? null
    }))
  }
  return { set: { "factory-stack": { visibility: "maintainers", body } } }
}
