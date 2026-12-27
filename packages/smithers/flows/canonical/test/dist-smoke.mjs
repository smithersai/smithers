import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"

const require = createRequire(import.meta.url)

test("the built serializer subpath shares canonical bytes for CJS and ESM", async () => {
  const cjs = require("../dist/cjs/Serializer.js")
  const esm = await import("../dist/esm/Serializer.js")
  assert.equal(cjs.canonicalize({ b: 2, a: 1 }), '{"a":1,"b":2}')
  assert.equal(esm.canonicalize({ b: 2, a: 1 }), '{"a":1,"b":2}')
})

test("the built root exports canonicalize to CJS and ESM consumers", async () => {
  const cjs = require("../dist/cjs/index.js")
  const esm = await import("../dist/esm/index.js")
  assert.equal(cjs.canonicalize({ b: 2, a: 1 }), '{"a":1,"b":2}')
  assert.equal(esm.canonicalize({ b: 2, a: 1 }), '{"a":1,"b":2}')
  for (const api of [cjs, esm]) {
    assert.equal(api.BoundedJson.encodedStringBytes("\n"), 4)
    assert.equal(api.BoundedJson.admit({ ok: true }, { maxDepth: 2, maxNodes: 4, maxMembers: 2 }).ok, true)
  }
})

test("published readers preserve size boundaries and distinguish quoted keys from nested paths", async () => {
  for (const { BoundedJson, canonicalize } of [require("../dist/cjs/index.js"), await import("../dist/esm/index.js")]) {
    const limits = { maxNodes: 128, maxDepth: 8, maxMembers: 64, maxStringBytes: 10000, maxKeyBytes: 256 }
    for (const key of ["a.b", "a[0]", "0", "", "x\ny", "t\"z", "🤖", "\\"]) {
      const rejected = BoundedJson.admitStrict({ [key]: [undefined] }, { ...limits, maxBytes: 10000 })
      assert.equal(rejected.ok, false)
      assert.equal(rejected.path, `$[${JSON.stringify(key)}][0]`)
      for (const size of [1023, 1024, 1025]) {
        for (const tail of ["", "\t", "\u0000", "\\", '"', "💧"]) {
          const input = { [key]: ["x".repeat(size - tail.length) + tail] }
          const encoded = JSON.stringify(input)
          const bytes = Buffer.byteLength(encoded)
          const accepted = BoundedJson.admitStrict(JSON.parse(encoded), { ...limits, maxBytes: bytes })
          assert.equal(accepted.ok, true)
          assert.equal(canonicalize(accepted.value), encoded)
          assert.equal(BoundedJson.admitStrict(input, { ...limits, maxBytes: bytes - 1 }).ok, false)
        }
      }
    }
    // b98720a2 and 8bc6f7b6: ToLength must reject bigint and coerce exactly once.
    for (const length of [0n, 1n, -2, 1.75, 3, NaN]) {
      let reads = 0
      let coercions = 0
      const proxied = new Proxy([1, 2], {
        get(target, key, receiver) {
          if (key !== "length") return Reflect.get(target, key, receiver)
          reads++
          return {
            valueOf() {
              coercions++
              return length
            }
          }
        }
      })
      if (typeof length === "bigint") assert.throws(() => canonicalize(proxied), { code: "canonical_getter_threw" })
      else assert.equal(canonicalize(proxied), JSON.stringify(new Proxy([1, 2], {
        get: (target, key, receiver) => key === "length" ? length : Reflect.get(target, key, receiver)
      })))
      assert.equal(reads, 1)
      assert.equal(coercions, 1)
    }
  }
})
