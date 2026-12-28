import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { utimes } from "node:fs/promises"
import { join, relative } from "node:path"
import { digestFiles } from "../../src/Input.ts"
import * as Fs from "../../src/SafeFs.ts"
import { workspace } from "./discovery.mjs"

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
function seeded(seed) {
  return (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 4) % n
  }
}

export async function buffers(repeats = 512) {
  return workspace(async (root, write) => {
    const rand = seeded(0x82dc668f)
    const index = Fs.makeDigestIndex()
    assert.equal(Fs.chunkBytes, 262144)
    const sizes = [0, 1, 262143, 262144, 262145, 524288, ...Array.from({ length: 128 }, () => rand(16384))]
    const observed = [], digests = []
    let stats = 0, opens = 0
    const io = {
      ...Fs.defaultIo,
      lstat: (p) => {
        stats++
        return Fs.defaultIo.lstat(p)
      },
      open: async (p) => {
        opens++
        const h = await Fs.defaultIo.open(p)
        let first = true
        return {
          ...h,
          read: (b) => {
            if (first) observed.push(b.byteLength)
            first = false
            assert.equal(b.byteLength, observed.at(-1))
            return h.read(b)
          }
        }
      }
    }
    for (const [i, size] of sizes.entries()) {
      const body = Buffer.alloc(size)
      for (let j = 0; j < size; j++) body[j] = (i + j + Math.floor(j / 262144)) % 251
      await write(String(i), body)
      const value = await Fs.digestFile(join(root, String(i)), { root, io, digests: index })
      assert.equal(value, hash(body))
      assert.equal(observed.length, i + 1)
      assert.equal(observed[i], Math.min(262144, size + 1))
      digests.push(value)
    }
    const initial = stats
    assert.ok(initial >= sizes.length)
    const requests = Array.from({ length: repeats }, () => rand(sizes.length))
    const traces = []
    const warmed = [...digests.keys()]
    for (let offset = 0; offset < requests.length; offset += 16) {
      const picks = requests.slice(offset, offset + 16)
      const before = opens
      for (const i of picks) {
        assert.equal(await Fs.digestFile(join(root, String(i)), { root, io, digests: index }), digests[i])
      }
      traces.push([warmed.filter((key) => picks.includes(key)), picks, opens - before])
    }
    assert.equal(stats, initial)
    assert.equal(opens, sizes.length)
    return { sizes, observed, requests, traces }
  })
}

// Model a second invocation after the filesystem timestamp settle window.
const later = (rows = []) =>
  Fs.makeDigestIndex(rows, () => BigInt(Date.now()) * 1000000n + Fs.settledNanoseconds + 1000000000n)

export async function hotIndex() {
  return workspace(async (root, write) => {
    const rand = seeded(0xd1031d98)
    const files = Array.from({ length: 48 }, (_, i) => "d" + (i % 6) + "/f" + i)
    const digests = files.map(hash)
    for (const path of files) await write(path, path)
    const first = later()
    await digestFiles(root, files, { digests: first })
    const index = later(first.rows)
    const stats = [], resolved = [], opens = []
    const io = {
      ...Fs.defaultIo,
      open: (p) => {
        opens.push(p)
        return Fs.defaultIo.open(p)
      },
      lstat: (p) => {
        stats.push(relative(root, p).replaceAll("\\", "/"))
        return Fs.defaultIo.lstat(p)
      },
      realpath: (p) => {
        resolved.push(relative(root, p))
        return Fs.defaultIo.realpath(p)
      }
    }
    const traces = []
    const seen = new Set(), parents = new Set()
    for (let batch = 0; batch < 10; batch++) {
      const ids = batch === 9 ? files.map((_, i) => i) : Array.from({ length: 11 }, () => rand(files.length))
      const picks = [...new Set(ids)]
      const known = [...seen], knownParents = [...parents]
      const paths = picks.map((i) => files[i])
      const before = stats.length, earlier = resolved.length
      const got = await digestFiles(root, paths, { io, digests: index, concurrency: [1, 4, 16][batch % 3] })
      assert.deepEqual(got, paths.toSorted().map((path) => ({ path, digest: digests[files.indexOf(path)] })))
      const actual = stats.slice(before)
      const locations = resolved.slice(earlier)
      assert.equal(locations.shift(), "", "each batch canonicalizes the workspace once")
      const folders = picks.map((i) => i % 6)
      assert.deepEqual(actual.sort(), picks.filter((i) => !seen.has(i)).map((i) => files[i]).sort())
      assert.deepEqual(
        locations.sort(),
        [...new Set(folders)].filter((i) => !parents.has(i)).map((i) => "d" + i).sort()
      )
      traces.push([known, picks, actual.length], [knownParents, folders, locations.length])
      for (const i of picks) {
        seen.add(i)
        parents.add(i % 6)
      }
    }
    assert.deepEqual(opens, [])
    const replacement = "x".repeat(files[0].length)
    await write(files[0], replacement)
    await utimes(join(root, files[0]), 1000000000, 1000000000)
    const changed = await digestFiles(root, [files[0]], { digests: later(index.rows) })
    assert.deepEqual(changed, [{ path: files[0], digest: hash(replacement) }])
    return traces
  })
}
