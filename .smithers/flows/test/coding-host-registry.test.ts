import { NodeCrypto as NativeCrypto } from "@effect/platform-node"
import { NodeServices } from "@effect/platform-node"
import * as Descriptor from "@smthrs/registry/Descriptor"
import * as Executable from "@smthrs/registry/Executable"
import * as Registry from "@smthrs/registry/Registry"
import { Effect } from "effect"
import * as EffectLayer from "effect/Layer"
import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import * as HostRegistry from "../coding/host-registry.ts"

const parent = fileURLToPath(new URL("../", import.meta.url))
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
const source = `import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Schema } from "effect"
export default Flow.make("probe", { description: "Original source", payload: {}, success: Schema.String,
 body: () => Node.succeed("original") })`

test("host execution snapshots stay outside source and restore the prior closure after restart", async () => {
  const temporary = await mkdtemp(join(parent, ".host-registry-"))
  const root = join(temporary, "source"), state = join(temporary, "state")
  try {
    await mkdir(join(root, ".smithers", "flows", "probe"), { recursive: true })
    const entry = join(root, ".smithers", "flows", "probe", "flow.ts")
    await writeFile(entry, source)
    const publish = Effect.gen(function*() {
      const registry = yield* Registry.Registry
      const descriptor = yield* registry.get("probe")
      const executable = yield* Executable.fromDescriptor(descriptor, { delegates: [], snapshots: registry.snapshots })
      yield* registry.snapshots!.pin(executable)
      return Descriptor.executionDigest(descriptor)!
    })
    const digest = await Effect.runPromise(publish.pipe(
      Effect.provide(HostRegistry.layer(root, state, EffectLayer.mergeAll(NodeServices.layer, NativeCrypto.layer))),
      Effect.provide(EffectLayer.mergeAll(NodeServices.layer, NativeCrypto.layer)),
      Effect.scoped
    ))
    assert.equal(await readFile(entry, "utf8"), source)
    await assert.rejects(lstat(join(root, ".flows")), { code: "ENOENT" })
    assert.ok((await lstat(join(state, "registry", ".flows", "executions", `${digest}.json`))).isFile())
    await writeFile(entry, source.replaceAll("original", "edited"))
    const retained = await Effect.runPromise(
      Effect.gen(function*() {
        const registry = yield* Registry.Registry
        return yield* registry.snapshots!.restore(digest)
      }).pipe(
        Effect.provide(HostRegistry.layer(root, state, EffectLayer.mergeAll(NodeServices.layer, NativeCrypto.layer))),
        Effect.provide(EffectLayer.mergeAll(NodeServices.layer, NativeCrypto.layer)),
        Effect.scoped
      )
    )
    assert.equal(retained.descriptor.description, "Original source")
    assert.equal(new TextDecoder().decode(retained.bytes), source)
    await assert.rejects(lstat(join(root, ".flows")), { code: "ENOENT" })
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

test("legacy archives relocate once and finish after a partial migration", async () => {
  const temporary = await mkdtemp(join(parent, ".host-registry-"))
  const root = join(temporary, "source"), state = join(temporary, "state")
  try {
    for (const kind of ["objects", "executions"]) {
      await mkdir(join(root, ".flows", kind), { recursive: true })
      await writeFile(join(root, ".flows", kind, "retained"), kind)
    }
    await run(HostRegistry.relocateExecutionArchive(root, state))
    await run(HostRegistry.relocateExecutionArchive(root, state))
    for (const kind of ["objects", "executions"]) {
      assert.equal(await readFile(join(state, "registry", ".flows", kind, "retained"), "utf8"), kind)
      await assert.rejects(lstat(join(root, ".flows", kind)), { code: "ENOENT" })
    }
    // The first rename survived a crash; the second directory was not moved.
    await rm(join(state, "registry", ".flows", "executions"), { recursive: true })
    await mkdir(join(root, ".flows", "executions"))
    await writeFile(join(root, ".flows", "executions", "retained"), "execution evidence")
    await run(HostRegistry.relocateExecutionArchive(root, state))
    assert.equal(
      await readFile(join(state, "registry", ".flows", "executions", "retained"), "utf8"),
      "execution evidence"
    )
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

test("archive relocation refuses links and collisions without changing retained bytes", async () => {
  const temporary = await mkdtemp(join(parent, ".host-registry-"))
  const root = join(temporary, "source"), state = join(temporary, "state")
  try {
    await mkdir(root)
    await mkdir(join(state, "registry", ".flows", "objects"), { recursive: true })
    await writeFile(join(state, "registry", ".flows", "objects", "retained"), "current")
    await symlink(join(state, "registry", ".flows"), join(root, ".flows"))
    await assert.rejects(run(HostRegistry.relocateExecutionArchive(root, state)), /not a directory/)
    await rm(join(root, ".flows"))
    await mkdir(join(root, ".flows", "objects"), { recursive: true })
    await writeFile(join(root, ".flows", "objects", "retained"), "legacy")
    await assert.rejects(run(HostRegistry.relocateExecutionArchive(root, state)), /conflicts/)
    assert.equal(await readFile(join(root, ".flows", "objects", "retained"), "utf8"), "legacy")
    assert.equal(await readFile(join(state, "registry", ".flows", "objects", "retained"), "utf8"), "current")
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

test("entries the ordinary CLI writes after the first migration merge on the next start", async () => {
  const temporary = await mkdtemp(join(parent, ".host-registry-"))
  const root = join(temporary, "source"), state = join(temporary, "state")
  const archive = join(state, "registry", ".flows")
  const write = async (path: string, text: string) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  }
  try {
    await write(join(root, ".flows", "objects", "one"), "one")
    await write(join(root, ".flows", "executions", "a.json"), "a")
    await run(HostRegistry.relocateExecutionArchive(root, state))
    // The CLI publishes again: an object the archive already holds, a new one, and a nested one.
    await write(join(root, ".flows", "objects", "one"), "one")
    await write(join(root, ".flows", "objects", "two"), "two")
    await write(join(root, ".flows", "objects", "nested", "three"), "three")
    await write(join(root, ".flows", "executions", "b.json"), "b")
    await run(HostRegistry.relocateExecutionArchive(root, state))
    for (
      const [path, text] of [
        ["objects/one", "one"],
        ["objects/two", "two"],
        ["objects/nested/three", "three"],
        ["executions/a.json", "a"],
        ["executions/b.json", "b"]
      ]
    ) assert.equal(await readFile(join(archive, path!), "utf8"), text)
    assert.deepEqual(await readdir(join(root, ".flows")), [], "nothing is left to migrate again")

    // A crashed publisher's lease on each side says nothing about the records and never blocks a start.
    await write(join(root, ".flows", "executions", "b.json.lock"), "pid 1")
    await write(join(archive, "executions", "b.json.lock"), "pid 2")
    await write(join(root, ".flows", "executions", ".snapshot-x", "partial"), "half")
    await run(HostRegistry.relocateExecutionArchive(root, state))
    assert.equal(await readFile(join(root, ".flows", "executions", "b.json.lock"), "utf8"), "pid 1")
    assert.equal(await readFile(join(archive, "executions", "b.json.lock"), "utf8"), "pid 2")
    assert.deepEqual((await readdir(join(root, ".flows", "executions"))).sort(), [".snapshot-x", "b.json.lock"])

    // One conflicting record refuses the whole migration before anything moves, and names both copies.
    await write(join(root, ".flows", "executions", "b.json"), "different")
    await write(join(root, ".flows", "objects", "four"), "four")
    await assert.rejects(run(HostRegistry.relocateExecutionArchive(root, state)), (error: Error) => {
      assert.match(error.message, /conflicts with retained state/)
      assert.ok(error.message.includes(join(root, ".flows", "executions", "b.json")))
      assert.ok(error.message.includes(join(archive, "executions", "b.json")))
      return true
    })
    assert.equal(await readFile(join(root, ".flows", "executions", "b.json"), "utf8"), "different")
    assert.equal(await readFile(join(archive, "executions", "b.json"), "utf8"), "b")
    assert.equal(await readFile(join(root, ".flows", "objects", "four"), "utf8"), "four", "nothing moved")

    // A link in the archive is never followed or replaced.
    await rm(join(root, ".flows", "executions", "b.json"))
    await symlink(join(temporary, "elsewhere"), join(root, ".flows", "objects", "linked"))
    await assert.rejects(run(HostRegistry.relocateExecutionArchive(root, state)), /unsupported entry/)
    assert.ok((await lstat(join(root, ".flows", "objects", "linked"))).isSymbolicLink())
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})
