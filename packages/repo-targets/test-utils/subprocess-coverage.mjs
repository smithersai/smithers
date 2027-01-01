// Run in its own Node process so the controlled filesystem read cannot reach other Vitest workers.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import provider from "@vitest/coverage-v8"

const root = mkdtempSync(join(tmpdir(), "coverage-child-"))
const raw = join(root, "subprocess")
const reports = join(root, "reports")
const filename = "coverage-12345-1798761600000-0.json"
const path = join(raw, filename)
const invalidReport = (reads, first, last) => (error) => {
  assert.ok(error instanceof SyntaxError)
  assert.ok(error.cause instanceof SyntaxError)
  assert.equal(error.message, `Invalid V8 child coverage ${filename} after ${reads} reads (${first} to ${last} bytes)`)
  return true
}
const other = join(raw, "coverage-2.json")
const read = fs.readFile
const take = () => provider.takeCoverage({ coverageFilesDirectory: reports })
try {
  mkdirSync(raw)
  mkdirSync(reports)
  const script = join(root, "ran.js")
  writeFileSync(script, "x()")
  const record = (count) => JSON.stringify({
    result: [{
      scriptId: "1",
      url: pathToFileURL(script).href,
      functions: [{ functionName: "", isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: 3, count }] }]
    }]
  })
  provider.session = { post: async () => ({ result: [] }) }
  provider.extendedContextCoverageDir = raw
  let reads = 0
  let finishAfter = 1
  fs.readFile = async (name, ...args) => {
    const value = await read(name, ...args)
    // A large report can still be growing on the last read of the initial
    // backoff. Supply a longer prefix after each read, then finish the write.
    if (resolve(name) === path) {
      reads++
      writeFileSync(path, reads === finishAfter ? record(1) : record(1).slice(0, 11 + reads))
    }
    return value
  }
  syncBuiltinESMExports()
  for (finishAfter of [1, 9]) {
    reads = 0
    writeFileSync(path, '{"result":[')
    writeFileSync(other, record(2))
    const report = await take()
    const { result } = JSON.parse(readFileSync(report, "utf8"))
    assert.deepEqual(result.map((entry) => entry.functions[0].ranges[0].count).sort(), [1, 2])
    assert.equal(reads, finishAfter + 1)
    assert.deepEqual(readdirSync(raw), [])
  }

  // Verify the last permitted read and the upper bound without sleeping for
  // two more full windows. This file runs in a dedicated Node process.
  const timer = globalThis.setTimeout
  try {
    const delays = []
    globalThis.setTimeout = (callback, delay) => {
      assert.ok(delays.length < 16, "coverage retried beyond two windows")
      delays.push(delay)
      return setImmediate(callback)
    }
    const window = [5, 10, 20, 40, 80, 160, 320, 640]
    for (finishAfter of [16, 18]) {
      reads = 0
      delays.length = 0
      writeFileSync(path, '{"result":[')
      writeFileSync(other, record(4))
      if (finishAfter === 16) {
        const report = await take()
        const { result } = JSON.parse(readFileSync(report, "utf8"))
        assert.deepEqual(result.map((entry) => entry.functions[0].ranges[0].count).sort(), [1, 4])
        assert.deepEqual(readdirSync(raw), [])
      } else {
        await assert.rejects(take, invalidReport(17, 11, 27))
        assert.equal(readFileSync(path, "utf8"), record(1).slice(0, 11 + reads))
        assert.equal(readFileSync(other, "utf8"), record(4))
        assert.equal(readdirSync(reports).length, 3)
      }
      assert.equal(reads, 17)
      assert.deepEqual(delays, [...window, ...window])
    }
  } finally {
    globalThis.setTimeout = timer
  }

  // Never turn a truncated report into a green run, or destroy its complete sibling.
  fs.readFile = read
  syncBuiltinESMExports()
  writeFileSync(path, "")
  writeFileSync(other, record(3))
  await assert.rejects(take, invalidReport(9, 0, 0))
  assert.equal(readFileSync(path, "utf8"), "")

  // Count encoded bytes, even when the broken JSON contains multibyte text.
  const partial = '{"result":["λ"'
  writeFileSync(path, partial)
  const bytes = Buffer.byteLength(partial)
  await assert.rejects(take, invalidReport(9, bytes, bytes))
  assert.equal(readFileSync(path, "utf8"), partial)
  assert.equal(readFileSync(other, "utf8"), record(3))
  assert.equal(readdirSync(reports).length, 3)
} finally {
  fs.readFile = read
  syncBuiltinESMExports()
  rmSync(root, { recursive: true, force: true })
}
