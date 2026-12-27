import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { shardInputs } from "../src/internal/ShardInputs.ts"

const a = "a".repeat(64)
const b = "b".repeat(64)
const root = { _tag: "InstalledTree", path: "node_modules", digest: a }
const local = { ...root, path: "private/node_modules", digest: b }
const tool = { _tag: "Executable", source: "/private/tool", digest: a }
const command = { ...tool, source: "/private/helper", digest: b }
const target = (inputs: unknown) => ({
  keyPreview: a,
  keyMaterial: { inputs, body: null, layers: [], capabilities: [] }
})
const project = (toolchain: Array<unknown>, executable: Array<unknown>) =>
  shardInputs(target({ toolchain, execution: { executable, environmentDigest: "private" } }), a)
const hash = (text: string) => createHash("sha256").update(text).digest("hex")

describe("local sharded CI input diagnostics", () => {
  it("groups content digests without disclosing paths, values or the original hashes", () => {
    const snapshot = project([tool, local, root, null, { _tag: "Manifest" }], [command, { _tag: "ToolVersions" }])
    expect(snapshot).toEqual({ root: hash(a), packages: hash(b), tools: hash(a), commands: hash(b) })
    expect(JSON.stringify(snapshot)).not.toContain("private")
    expect(project([root, local, tool], [command])).toEqual(snapshot)
    expect(project([root, local, tool], [{ ...command, digest: a }])).toEqual({ ...snapshot, commands: hash(a) })
    expect(project([tool, root, local, { ...local, digest: a }], [command])).toEqual({
      ...snapshot,
      packages: hash(a + b)
    })
    expect(shardInputs(target({ toolchain: [tool] }), a)).toEqual({
      root: hash(""),
      packages: hash(""),
      tools: hash(a),
      commands: hash("")
    })
  })

  it("omits absent, empty, incomplete and superseded input evidence", () => {
    expect(shardInputs(undefined, a)).toBeUndefined()
    expect(shardInputs(target({ toolchain: [tool] }), b)).toBeUndefined()
    for (const inputs of [null, {}, { toolchain: [], execution: {} }]) {
      expect(shardInputs(target(inputs), a)).toBeUndefined()
    }
    for (const digest of [undefined, "private", a + "a"]) {
      expect(project([{ ...local, digest }], [command])).toBeUndefined()
      expect(project([{ ...tool, digest }], [command])).toBeUndefined()
      expect(project([tool], [{ ...command, digest }])).toBeUndefined()
    }
  })
})
