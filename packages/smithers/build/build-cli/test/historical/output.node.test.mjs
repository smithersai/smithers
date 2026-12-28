import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { test } from "node:test"
import { attemptDetails } from "../../src/internal/FailedTestFiles.ts"
import { make } from "../../src/OutputStream.ts"

const secret = "dummy-sensitive-value-314159"
const observe = (stdout, stderr, chunker) => {
  const result = { stdout: "", stderr: "" }
  const o = make({
    write: (stream, text) => {
      result[stream] += text
    },
    environment: { API_TOKEN: secret },
    maximumLines: 1000,
    lastLines: 2
  })
  for (const chunk of chunker(Buffer.from(stdout))) o.onStdout(chunk)
  for (const chunk of chunker(Buffer.from(stderr))) o.onStderr(chunk)
  o.close()
  o.close()
  o.onStdout(Buffer.from("ignored after close"))
  return result
}

test("seed 0x0a75: 500 random byte partitions preserve UTF-8, CSI stripping and redaction per pipe", () => {
  const stdout = `alpha 🙂 漢字\nvalue \u001b[31m${secret}\u001b[0m\nomega no newline`
  const stderr = `other pipe é\n${secret}\n`
  const baseline = observe(stdout, stderr, (b) => [b])
  assert.equal(baseline.stdout, `alpha 🙂 漢字\nvalue [REDACTED]\nomega no newline\n`)
  assert.ok(!JSON.stringify(baseline).includes(secret))
  let state = 0x0a75
  for (let trial = 0; trial < 500; trial++) {
    const chunks = (buffer) => {
      const parts = []
      for (let index = 0; index < buffer.length;) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        const end = Math.min(buffer.length, index + 1 + state % 11)
        parts.push(buffer.subarray(index, end))
        index = end
      }
      return parts
    }
    assert.deepEqual(observe(stdout, stderr, chunks), baseline, `seed=0x0a75 trial=${trial}`)
  }
})

test("omitted failure/frame and slowest file survive folding without titles or sensitive values", () => {
  const output = [], samples = []
  const o = make({
    write: (stream, text) => output.push([stream, text]),
    environment: { API_TOKEN: secret },
    maximumLines: 1,
    lastLines: 2,
    onSlowestTest: (s) => samples.push(s)
  })
  o.onStdout(Buffer.from("head\nFAIL test/a.test.ts secret title\n❯ test/a.test.ts:3:4\n"))
  o.onStderr(Buffer.from(`❯ |node| tests/b.spec.ts (2 tests | 1 failed) 12345ms\n❯ tests/b.spec.ts:9:2\n${secret}\n`))
  for (let i = 0; i < 100; i++) o.onStdout(Buffer.from(`noise ${i}\n`))
  o.onStderr(Buffer.from("tail stderr\n"))
  o.onStdout(Buffer.from("tail stdout\n"))
  o.close()
  const text = output.map(([, text]) => text).join("")
  assert.ok(text.includes("failed test files in omitted output: test/a.test.ts"))
  assert.ok(text.includes("first omitted test frame: test/a.test.ts:3:4"))
  assert.ok(text.includes("first omitted test frame: tests/b.spec.ts:9:2"))
  assert.ok(text.endsWith("tail stderr\ntail stdout\n"))
  assert.ok(!text.includes("secret title"))
  assert.ok(!text.includes(secret))
  assert.deepEqual(samples, [{ key: createHash("sha256").update("tests/b.spec.ts").digest("hex"), ms: 12345 }])
  const details = attemptDetails(output)
  assert.equal(details.frame, "test/a.test.ts:3:4")
  assert.equal(details.summary, "test/a.test.ts, tests/b.spec.ts")
  assert.ok(output.length < 16, `bounded summary emitted ${output.length} rows`)
})

test("real failed child process traverses both UTF-8 pipes through folding and retry receipt parsing", {
  timeout: 10000
}, async () => {
  const output = [],
    o = make({
      write: (stream, text) => output.push([stream, text]),
      environment: { API_TOKEN: secret },
      maximumLines: 1,
      lastLines: 2
    })
  const script =
    `process.stdout.write('head\\nFAIL test/child.test.ts private title\\n❯ test/child.test.ts:7:8\\n');process.stderr.write('FAIL tests/error.spec.ts private title\\n❯ tests/error.spec.ts:9:2\\n');for(let i=0;i<100;i++){process.stdout.write('🙂 noise '+i+'\\n');process.stderr.write('error noise '+i+'\\n')}process.exitCode=1`
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "pipe"] })
  child.stdout.on("data", o.onStdout)
  child.stderr.on("data", o.onStderr)
  const [code, signal] = await once(child, "close")
  o.close()
  assert.equal(code, 1)
  assert.equal(signal, null)
  const details = attemptDetails(output)
  assert.ok(details.summary.includes("test/child.test.ts"))
  assert.ok(details.summary.includes("tests/error.spec.ts"))
  assert.match(details.frame, /^(test\/child.test.ts:7:8|tests\/error.spec.ts:9:2)$/)
  assert.ok(!output.map(([, text]) => text).join("").includes("private title"))
})
