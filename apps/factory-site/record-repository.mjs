// Run only with a trusted Factory installation and the public Smithers repository.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve, posix } from "node:path"
import { pathToFileURL } from "node:url"

const [, , host, checkout, base] = process.argv
assert(host && checkout && /^[a-f0-9]{40}$/.test(base), "Expected HOST CHECKOUT FULL_COMMIT")
const load = (name) => import(pathToFileURL(resolve(host, "apps/mvp/scripts/factory", name + ".mjs")))
const { service } = await load("service")
const { prepare, stackPath } = await load("repository")
// Use the same parser and generator as the trusted host, even without an installed workspace.
const { dependencies, generate } = await import(pathToFileURL(resolve(host, ".smithers/flows/factory/recipe.ts")))
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim()
assert.match(
  git(checkout, "remote", "get-url", "origin"),
  /^(https:\/\/github.com\/|git@github.com:)smithersai\/smithers(\.git)?$/
)
git(checkout, "merge-base", "--is-ancestor", base, "origin/main")

// Publish only the literal edges consumed by the collectors. No full sources,
// review data, local paths or mutable worktree files enter the recording.
function reduce(change, files) {
  const reduced = Object.create(null)
  if (change.spec === "collect citations") {
    for (const [path, source] of Object.entries(files))
      reduced[path] = Array.from(source.matchAll(/\x60((?:[\w.-]+\/)+[\w.-]+\.[a-z]{2,4})\x60/g), (m) => m[0]).join("\n")
  } else {
    for (const { source, inputs } of dependencies(change, (path) => files[path], (path) => Object.hasOwn(files, path))) {
      for (const path of inputs) reduced[path] ??= ""
      reduced[source] = inputs.map((path) => 'import "./' + posix.relative(posix.dirname(source), path) + '"').join("\n")
    }
  }
  return reduced
}

async function capture(app) {
  const tree = app.repo.snapshot(base)
  const stack = JSON.parse(tree.read(stackPath))
  assert.deepEqual(
    stack.changes.map((c) => c.id),
    ["quickstart", "onboarding", "migration", "registry", "impact"]
  )
  const inputs = {}
  const expected = {}
  for (const change of stack.changes) {
    if (!change.witness) continue
    const { files } = JSON.parse(prepare(change, tree, new Map()))
    inputs[change.id] = reduce(change, files)
    const declaration = tree.read(change.witness)
    const start = declaration.indexOf(change.start) + change.start.length
    const block = declaration.slice(start, declaration.indexOf(change.end, start))
    expected[change.id] = Array.from(block.matchAll(/"([^"]+)"/g), ([, path]) =>
      path.startsWith("//") ? path.slice(2) : posix.join(posix.dirname(change.witness), path)
    ).sort()
  }
  let id = 0
  async function call(name, fields) {
    const { result, error } = JSON.parse(
      await app.rpc(
        JSON.stringify({
          jsonrpc: "2.0",
          id: ++id,
          method: "tools/call",
          params: { name: "factory__" + name, arguments: fields }
        })
      )
    )
    assert(!error && result && !result.isError, JSON.stringify(error ?? result))
    await app.wait()
  }
  const runs = []
  let firstProof
  async function run(request) {
    const edition = app.snapshot().edition
    await call("rebuild", { edition, request })
    const info = app.details(request)
    const { rows, ms, reused, state, toolchain, proof, ci } = info
    console.error(request, state, ms + "ms", reused + " reused", info.error ?? "")
    assert.equal(info.base, base)
    assert.equal(info.edition, edition)
    assert.equal(state, request === "direct" ? "Failed" : "Passed")
    if (state === "Failed") {
      assert.match(info.error, /^Input mismatch · missing /)
      assert.equal(rows.at(-1).id, "migration")
      assert(!ci && !proof)
    } else {
      assert.equal(proof.actual, proof.expected)
      firstProof ??= proof
      assert.deepEqual(proof, firstProof)
      assert.equal(ci.target, "//:verify")
    }
    const upstream = {}
    for (const row of rows) {
      const recipe = info.changes.find((c) => c.id === row.id)
      upstream[row.id] = generate({ recipe, files: inputs[row.id] ?? {}, upstream })
      assert.equal(upstream[row.id], row.body, row.id + " projection changed the bytes")
    }
    runs.push({
      request,
      edition,
      toolchain,
      ms,
      reused,
      state,
      ci,
      rows: rows.map(({ id, rev, reused, digest, bytes, input }) => ({ id, rev, reused, digest, bytes, input }))
    })
    return proof
  }
  const proof = await run("cold")
  await run("warm")
  await call("amend", { id: "migration", rev: "1", spec: "collect direct" })
  await run("direct")
  await call("amend", { id: "migration", rev: "2", spec: "collect transitive" })
  await run("repair")
  await call("amend", { id: "impact", rev: "1", spec: "index by target" })
  await run("target")
  return { schema: "smithers/repository/1", base, stack, inputs, expected, proof, runs }
}

const dir = mkdtempSync(join(tmpdir(), "factory-smithers-"))
try {
  // A fresh local object borrower has its own refs, index, journal and Flow cache.
  git(dir, "init", "-q")
  const objects = git(checkout, "rev-parse", "--path-format=absolute", "--git-path", "objects")
  assert(!/[\n\r]/.test(objects))
  writeFileSync(join(dir, ".git/objects/info/alternates"), objects + "\n")
  git(dir, "update-ref", "--no-deref", "HEAD", base)
  const app = service(dir)
  try {
    console.log(JSON.stringify(await capture(app), null, 2))
  } finally {
    await app.wait()
    app.close()
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
