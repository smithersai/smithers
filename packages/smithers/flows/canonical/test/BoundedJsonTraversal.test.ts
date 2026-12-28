import { spawnSync } from "node:child_process"
import { describe, expect, it } from "vitest"
import * as BoundedJson from "../src/BoundedJson.ts"

const limits: BoundedJson.StrictLimits = {
  maxBytes: 1_024,
  maxDepth: 8,
  maxMembers: 16,
  maxNodes: 32,
  maxStringBytes: 128,
  maxKeyBytes: 64
}
const native = () => ({ value: "x", bytes: 3 })

describe("BoundedJson traversal costs", () => {
  it("never enumerates the keys of a nonordinary object", () => {
    let enumerations = 0
    const leaf = new Proxy(new Date(0), {
      ownKeys: (target) => {
        enumerations++
        return Reflect.ownKeys(target)
      }
    })
    expect(BoundedJson.admitStrict(leaf, limits, { native })).toEqual({ ok: true, value: "x" })
    expect(BoundedJson.admitStrict(leaf, limits))
      .toEqual({ ok: false, path: "$", complaint: "must be an ordinary record" })
    expect(enumerations).toBe(0)
  })

  it("does not count a native leaf as a container", () => {
    expect(BoundedJson.admitStrict([new Date(0)], { ...limits, maxDepth: 1 }, { native }))
      .toEqual({ ok: true, value: ["x"] })
  })

  it("still refuses ordinary containers at the depth limit when an adapter is present", () => {
    for (const value of [[{}], [[]]]) {
      expect(BoundedJson.admitStrict(value, { ...limits, maxDepth: 1 }, { native }))
        .toEqual({ ok: false, path: "$[0]", complaint: "exceeds the depth limit of 1" })
    }
  })

  // The heap flag belongs to V8, so another engine cannot run this check.
  it.skipIf(process.versions["bun"] !== undefined)("admits deep input in a small heap", () => {
    const script = `
      const { admit, admitStrict } = await import(process.argv[1])
      let value = null
      for (let depth = 0; depth < 10000; depth++) value = [value]
      const limits = {
        maxBytes: 20004,
        maxDepth: 10000,
        maxMembers: 10000,
        maxNodes: 10001,
        maxStringBytes: 128,
        maxKeyBytes: 64
      }
      const ordinary = admit(value, limits).ok
      const strict = admitStrict(value, limits).ok
      process.stdout.write(ordinary + " " + strict)
    `
    const child = spawnSync(
      process.execPath,
      [
        "--max-old-space-size=128",
        "--input-type=module",
        "-e",
        script,
        new URL("../src/BoundedJson.ts", import.meta.url).href
      ],
      { encoding: "utf8" }
    )
    expect(child.stdout, child.stderr).toBe("true true")
    expect(child.status).toBe(0)
  })
})
