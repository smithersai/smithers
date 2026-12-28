import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import { Effect, Layer } from "effect"
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import * as Discovery from "../src/Discovery.ts"

const layer = Discovery.layer.pipe(Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)))
const flow = "---\ndescription: Review a change.\ncapabilities: []\n---\n\nCheck the diff.\n"

let root = ""
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "registry-depth-")))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const scan = () =>
  Effect.runPromise(
    Effect.gen(function*() {
      const discovery = yield* Discovery.Discovery
      return yield* discovery.scan({ source: "project", root, naming: "path" })
    }).pipe(Effect.provide(layer))
  )

describe("directory aliases", () => {
  it("discovers a depth-refused directory through a shallower alias", async () => {
    const segments = ["a", ...Array.from({ length: Discovery.maximumTraversalDepth }, () => "d")]
    const deep = join(root, ...segments)
    await mkdir(deep, { recursive: true })
    await writeFile(join(deep, "flow.mdx"), flow)
    await symlink(deep, join(root, "z"), "dir")

    const result = await scan()

    expect(result.entries.map((entry) => entry.name)).toEqual(["z"])
    expect(result.warnings.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: "max_depth_exceeded", path: deep }
    ])
  })

  it("still stops a true cycle", async () => {
    const review = join(root, "review")
    await mkdir(review)
    await writeFile(join(review, "flow.mdx"), flow)
    await symlink(review, join(review, "loop"), "dir")

    const result = await scan()

    expect(result.entries.map((entry) => entry.name)).toEqual(["review"])
    expect(result.warnings.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: "symlink_cycle", path: join(review, "loop") }
    ])
  })
})
