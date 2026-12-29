import assert from "node:assert/strict"
import { test } from "node:test"
import { Storage, size } from "./storage.mjs"

test("reference counts separate shared content from private edits through nested forks", () => {
  const storage = new Storage()
  const [seed, oak, leaf] = [new Blob(["seed"]), new Blob(["oak"]), new Blob(["🌱"])]
  storage.add("main", [seed, oak])
  storage.add("one", [seed, oak])
  storage.replace("one", oak, leaf)
  storage.add("two", [seed, leaf])
  assert.deepEqual(storage.totals(), { full: 23, used: 11, saved: 12, shared: 8, private: 3, opaque: 3 })
  storage.replace("two", leaf, oak)
  assert.deepEqual(storage.totals(), { full: 22, used: 11, saved: 11, shared: 7, private: 4, opaque: 3 })
  storage.replace("one", leaf, oak)
  assert.deepEqual(storage.totals(), { full: 21, used: 7, saved: 14, shared: 7, private: 0, opaque: 2 })
})

test("equal local sizes alone never prove equality and late matches update all living copies", async () => {
  const storage = new Storage()
  const [a, b, c] = ["fern", "fern", "twig"].map(text => new Blob([text]))
  storage.add("main", [a, b])
  storage.add("side", [a, b])
  assert.equal(storage.totals().used, 8)
  const reading = storage.identify(b, await b.arrayBuffer(), false)
  storage.replace("side", b, c)
  await Promise.all([reading, storage.identify(a, await a.arrayBuffer(), false),
    storage.identify(c, await c.arrayBuffer(), false)])
  assert.deepEqual(storage.totals(), { full: 16, used: 8, saved: 8, shared: 4, private: 4, opaque: 0 })
  storage.replace("side", a, c)
  assert.deepEqual(storage.totals(), { full: 16, used: 8, saved: 8, shared: 0, private: 8, opaque: 0 })
})

test("a superseded edit cannot return from a pending identity calculation", async () => {
  const storage = new Storage()
  const old = new Blob(["🌿"])
  const leaf = new Blob(["a"])
  storage.add("main", [old])
  const pending = storage.identify(old, await old.arrayBuffer(), false)
  storage.replace("main", old, leaf)
  await pending
  await storage.identify(old, null, false)
  assert.equal(storage.totals().used, 1)
})

test("renamed GitHub paths and edits matching committed bytes share one version", async () => {
  const storage = new Storage()
  const hello = { sha: "ce013625030ba8dba906f756967f9e9ca394464a", size: 6 }
  const match = new Blob(["hello\n"])
  storage.add("main", [hello, { ...hello }])
  await storage.identify(hello, null, true)
  assert.equal(storage.totals().shared, 0)
  storage.add("copy", [match, { ...hello }])
  await storage.identify(match, await match.arrayBuffer(), true)
  assert.deepEqual(storage.totals(), { full: 24, used: 6, saved: 18, shared: 6, private: 0, opaque: 0 })
})

test("zero bytes, unknown sizes, overflow and readable units stay distinct", () => {
  const storage = new Storage()
  const empty = new Blob([])
  storage.add("main", [empty])
  assert.deepEqual(storage.totals(), { full: 0, used: 0, saved: 0, shared: 0, private: 0, opaque: 1 })
  for (const n of [undefined, null, -1, NaN, 0.2, 2 ** 53]) {
    const bad = { size: n }
    storage.replace("main", empty, bad)
    assert.equal(storage.totals(), null)
    storage.replace("main", bad, empty)
    assert.equal(storage.totals().saved, 0)
  }
  storage.add("overflow", [{ size: Number.MAX_SAFE_INTEGER }, { size: 1 }])
  assert.equal(storage.totals(), null)
  assert.deepEqual([0, 999, 1500, 1e6, 4e9, 2e12, 6e15].map(size),
    ["0 B", "999 B", "1.5 KB", "1 MB", "4 GB", "2 TB", "6 PB"])
})

test("incremental accounting matches an independent recount after every fork and replacement", () => {
  const storage = new Storage()
  const pool = Array.from({ length: 19 }, (_, i) => new Blob(["x".repeat(i)]))
  const branches = [pool.slice(0, 12)]
  storage.add(0, branches[0])
  for (let step = 1; step <= 200; step++) {
    const branch = (step * 13) % branches.length
    const files = branches[branch]
    if (step % 11 === 1) {
      storage.add(branches.length, files)
      branches.push(files.slice())
    } else {
      const i = step % files.length
      const next = pool[step * 7 % pool.length]
      storage.replace(branch, files[i], next)
      files[i] = next
    }
    const sum = files => files.reduce((n, file) => n + file.size, 0)
    const all = branches.flat()
    const unique = [...new Set(all)]
    const shared = sum(unique.filter(file => branches.filter(row => row.includes(file)).length > 1))
    const full = sum(all), used = sum(unique)
    assert.deepEqual(storage.totals(), { full, used, saved: full - used, shared, private: used - shared,
      opaque: unique.length }, "step " + step)
  }
})
