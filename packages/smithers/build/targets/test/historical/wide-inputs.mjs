import assert from "node:assert/strict"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { isDeepStrictEqual } from "node:util"
import { BunSuite } from "../../src/BunSuite.ts"
import * as Input from "../../src/Input.ts"
import * as Fs from "../../src/SafeFs.ts"
import * as Target from "../../src/Target.ts"
import { workspace } from "./discovery.mjs"

function sizes() {
  let seed = 0x018c982b
  const counts = new Set([0, 1, 255, 256, 257, 511, 512, 513])
  for (let i = 0; i < 24; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    counts.add(seed % 514)
  }
  return [...counts].sort((a, b) => a - b)
}

export async function listing() {
  return workspace(async (root, write) => {
    const names = [], traces = []
    const original = fs.opendirSync
    const immediate = globalThis.setImmediate
    for (const n of sizes()) {
      while (names.length < n) {
        const name = "file-" + names.length
        names.push(name)
        await write(name, "")
      }
      const entry = await Fs.resolveDirectory(root, { root })
      assert.ok(entry)
      let opened = 0, closed = 0, reads = 0, active = false
      const yields = []
      let pending = false
      // This file runs in its own process. Observe the production defaults.
      try {
        fs.opendirSync = (path, options) => {
          if (path === root) assert.equal(options.bufferSize, 256)
          const dir = original(path, options)
          if (path !== root) return dir
          opened++
          active = true
          const read = dir.readSync.bind(dir), close = dir.closeSync.bind(dir)
          dir.readSync = () => {
            assert.equal(pending, false)
            reads++
            return read()
          }
          dir.closeSync = () => {
            active = false
            closed++
            return close()
          }
          return dir
        }
        syncBuiltinESMExports()
        globalThis.setImmediate = (callback, ...args) => {
          if (!active) return immediate(callback, ...args)
          yields.push(reads)
          pending = true
          return immediate(function(...values) {
            pending = false
            return callback.apply(this, values)
          }, ...args)
        }
        const rows = await Fs.listDirectory(root, entry, { root, directoryEntries: n })
        assert.deepEqual(rows.map((row) => row.name).sort(), [...names].sort())
        assert.equal(opened, 1)
        assert.equal(closed, 1)
        assert.equal(reads, n + 1)
        assert.deepEqual(yields, Array.from({ length: Math.floor(n / 256) }, (_, i) => (i + 1) * 256))
        traces.push([n, reads, yields.length])
        if (n > 0) {
          reads = 0
          await assert.rejects(Fs.listDirectory(root, entry, { root, directoryEntries: n - 1 }), /more than/)
          assert.equal(opened, 2)
          assert.equal(closed, 2)
          assert.equal(reads, n)
        }
      } finally {
        globalThis.setImmediate = immediate
        fs.opendirSync = original
        syncBuiltinESMExports()
      }
    }
    return traces
  })
}

export async function suite() {
  return workspace(async (root, write) => {
    const cwd = "packages/app"
    const base = ["src/index.ts", "test/a.test.ts", "vitest.config.ts"].map((p) => cwd + "/" + p)
    const helpers = Array.from({ length: 16 }, (_, i) => cwd + "/test/helpers/" + i + ".json")
    const extras = ["support/setup.mjs", ...helpers, cwd + "/tsconfig.json"]
    const data = [Input.file("//support/setup.mjs"), Input.glob("test/helpers/*.json"), Input.file("tsconfig.json")]
    const files = [...base, ...extras]
    for (const path of files) await write(path, "a")
    const target = BunSuite({ cwd, data })
    const inputs = Target.metadata(target).inputs
    for (const item of data) assert.ok(inputs.some((i) => isDeepStrictEqual(i, item)), item.path ?? item.pattern)
    const digest = async () => {
      const paths = []
      for (const input of inputs) {
        if (input._tag === "Glob") paths.push(...await Input.expandGlob(root, cwd, input))
        else if (input._tag === "File") paths.push(Input.resolvePath(cwd, input.path))
      }
      assert.deepEqual([...paths].sort(), [...files].sort())
      return Input.digestFiles(root, paths)
    }
    let last = await digest()
    const changes = []
    for (const path of [...extras, cwd + "/test/helpers/ignored.txt"]) {
      await write(path, "b")
      const next = await digest()
      assert.deepEqual(next.map((file) => file.path), last.map((file) => file.path))
      const moved = next.filter((file, i) => file.digest !== last[i].digest).map((file) => file.path)
      assert.deepEqual(moved, extras.includes(path) ? [path] : [])
      changes.push([files.indexOf(path) + 1, moved.map((p) => files.indexOf(p) + 1)])
      last = next
    }
    return { changes, count: files.length }
  })
}
