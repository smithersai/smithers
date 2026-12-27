import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import * as D from "../../src/internal/FailedTestFiles.ts"

const key = (name) => createHash("sha256").update(name).digest("hex")
test("retry receipt retains first file, same-pipe first frame and bounded matrix cause", () => {
  const result = D.attemptDetails([
    ["stdout", "FAIL test/first.test.ts private assertion text"],
    ["stderr", "❯ test/first.test.ts:90:2"], // no same-pipe failure
    ["stdout", "❯ test/first.test.ts:12:7"],
    ["stdout", "❯ test/first.test.ts:13:8"],
    [
      "stderr",
      "Storage matrix failed (sqlite) — test/first.test.ts · file 1 case 3 of 9 (timeout, 123ms), private title"
    ],
    ["stdout", "FAIL test/second.test.ts private title"]
  ])
  assert.deepEqual(result, {
    summary: "test/first.test.ts, test/second.test.ts",
    key: key("test/first.test.ts"),
    frame: "test/first.test.ts:12:7",
    discardedCase: { backend: "sqlite", index: 3, total: 9, reason: "timeout", ms: 123 }
  })
  assert.ok(!JSON.stringify(result).includes("private"))
})

test("folded diagnostics cannot invent a failed file or cross pipe boundaries", () => {
  for (const pipe of ["stdout", "stderr"]) {
    const other = pipe === "stdout" ? "stderr" : "stdout"
    const base = [[pipe, D.omittedPrefix + "test/a.test.ts"]]
    assert.equal(D.attemptDetails([...base, [other, D.framePrefix + "test/a.test.ts:1:2"]]).frame, undefined)
    assert.equal(D.attemptDetails([...base, [pipe, D.framePrefix + "test/a.test.ts:1:2"]]).frame, "test/a.test.ts:1:2")
    for (
      const payload of [
        "test/b.test.ts:1:2",
        "FAIL test/b.test.ts secret",
        "test/a.test.ts:0:2",
        "test/a.test.ts:1:0",
        "test/a.test.ts:100000000:2"
      ]
    ) {
      const actual = D.attemptDetails([...base, [pipe, D.framePrefix + payload]])
      assert.equal(actual.frame, undefined, payload)
      assert.equal(actual.summary, "test/a.test.ts")
    }
  }
})

test("passing titles, absolute paths, traversal and arbitrary diagnostic prefixes are excluded", () => {
  const files = D.make()
  for (
    const line of [
      "✓ test/lie.test.ts (1 test)",
      "❯ test/pass.test.ts (1 test)",
      "FAIL /tmp/private.test.ts title",
      "FAIL test/../private.test.ts title",
      "FAIL test/a.test.ts:1:2 title"
    ]
  ) files.add(line)
  assert.equal(files.summary(), "")
  files.add(" ❯ |node-v2| test/good.test.ts (2 tests | 1 failed) 10ms")
  files.add("FAIL tests\\windows.spec.mts title")
  assert.equal(files.summary(), "test/good.test.ts, tests/windows.spec.mts")
})

test("bounded summaries stop at 32 files and 1500 path characters", () => {
  const files = D.make()
  for (let i = 0; i < 10000; i++) files.addPath(`test/f${i}.test.ts`)
  const summary = files.summary().split(", ")
  assert.equal(summary.length, 33)
  assert.equal(summary.at(-1), "…")
  assert.equal(files.first(), "test/f0.test.ts")
  const long = D.make()
  for (let i = 0; i < 100; i++) long.addPath(`test/${"a".repeat(100)}${i}.test.ts`)
  assert.ok(long.summary().length <= 1501)
  assert.ok(long.summary().endsWith("…"))
})

test("matrix positions and timers reject overflow while preserving known categories", () => {
  const prefix = "Storage matrix failed (postgres) — test/a.test.ts · file 1 case "
  for (
    const position of [
      "0 of 2 (failure)",
      "3 of 2 (failure)",
      "1 of 0 (failure)",
      "1 of 2 (other)",
      "1000000 of 1000001 (failure)",
      "1 of 2 (failure, 86400000ms)"
    ]
  ) {
    assert.equal(D.attemptDetails([["stderr", prefix + position]]).discardedCase, undefined, position)
  }
  for (const ms of [NaN, Infinity, -1, 1.5, 86400000]) {
    assert.deepEqual(D.portableCase({ backend: "sqlite", index: 1, total: 2, reason: "failure", ms }), {
      backend: "sqlite",
      index: 1,
      total: 2,
      reason: "failure"
    })
  }
  assert.equal(
    D.caseSummary({ backend: "postgres", index: 2, total: 8, reason: "assertion", ms: 0 }),
    "postgres case 2 of 8 (assertion, 0ms)"
  )
})

test("seed 0x51d1a6: arbitrary passing text never becomes a failure or frame", () => {
  let state = 0x51d1a6
  for (let i = 0; i < 5000; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const name = `test/f${state}.test.ts`
    const result = D.attemptDetails([["stdout", `✓ ${name} (1 test) secret-${state}`], ["stdout", `❯ ${name}:1:2`]])
    assert.deepEqual(result, { summary: "", key: undefined }, `seed=0x51d1a6 iteration=${i}`)
    const accepted = D.attemptDetails([["stdout", `FAIL ${name} title`], ["stdout", `❯ ${name}:1:2`]])
    assert.equal(accepted.frame, `${name}:1:2`)
    assert.equal(accepted.key, key(name))
  }
})

test("real child CLI reads a failure log and writes a redacted receipt on disk", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildcli-history-diagnostics-"))
  try {
    const input = join(root, "attempt.json"), output = join(root, "receipt.json")
    await writeFile(
      input,
      JSON.stringify([["stderr", "FAIL test/cli.test.ts SECRET"], ["stderr", "❯ test/cli.test.ts:4:9"]])
    )
    const moduleUrl = new URL("../../src/internal/FailedTestFiles.ts", import.meta.url).href
    const script = `import {readFileSync,writeFileSync} from 'node:fs'; import {attemptDetails} from ${
      JSON.stringify(moduleUrl)
    }; writeFileSync(process.argv[2],JSON.stringify(attemptDetails(JSON.parse(readFileSync(process.argv[1],'utf8')))))`
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, input, output], {
      encoding: "utf8",
      timeout: 10000
    })
    assert.equal(child.status, 0, child.stderr)
    assert.deepEqual(JSON.parse(await readFile(output, "utf8")), {
      summary: "test/cli.test.ts",
      frame: "test/cli.test.ts:4:9",
      key: key("test/cli.test.ts")
    })
    assert.ok(!(await readFile(output, "utf8")).includes("SECRET"))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
