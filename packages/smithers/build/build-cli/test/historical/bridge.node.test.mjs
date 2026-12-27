import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { delimiter } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { parse as parseBenchmark } from "../../src/BenchReport.ts"
import { anchorSearchPath } from "../../src/Environment.ts"
import { attemptDetails } from "../../src/internal/FailedTestFiles.ts"
import { gitPathspecBatches } from "../../src/internal/GitPathspecBatches.ts"
import { defaultAdaptiveRestoreOptions, openEconomicsStore } from "../../src/internal/RemoteCacheEconomics.ts"
import { readBoundedStreamBytes } from "../../src/internal/RemoteCacheTransport.ts"
import { planExecutionBatches } from "../../src/internal/TestUnitSchedule.ts"
import { extract as extractMarkdown } from "../../src/MarkdownCodeBlocks.ts"

const proof = fileURLToPath(new URL("./Contracts.lean", import.meta.url))
const normalize = (bins) =>
  bins.map((b) => [...b].sort((a, b) => a - b)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
const parse = (text) => text === "" ? [] : text.split(";").map((bin) => bin === "" ? [] : bin.split(",").map(Number))

test("Lean 4.32 executable models agree with production on 1564 partition, budget, frame, recovery, grouping, stream, PATH and Markdown cases", async () => {
  const version = spawnSync("lean", ["--version"], { encoding: "utf8", timeout: 10000 })
  assert.equal(version.status, 0, version.stderr)
  assert.match(version.stdout, /version 4\.32\.0/)
  const commands = [], checks = []
  let state = 0x1ea432
  const next = (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % n
  }
  for (let trial = 0; trial < 240; trial++) {
    const paths = Array.from({ length: next(30) + 1 }, () => "🙂".repeat(next(3000)) + "a".repeat(next(3000)))
    const cost = (p) => Buffer.byteLength(p) + 9
    commands.push(`paths ${paths.map((p) => cost(":(literal)" + p)).join(",")}`)
    checks.push((line) =>
      assert.deepEqual(parse(line), gitPathspecBatches(paths).map((batch) => batch.map(cost)), `paths trial=${trial}`)
    )
    const weights = Array.from({ length: next(50) + 1 }, () => next(300) + 1).sort((a, b) => b - a)
    const units = weights.map((_, i) => ({
      label: `u${String(i).padStart(5, "0")}`,
      file: `test/u${i}.test.ts`,
      key: String(i),
      reached: []
    }))
    const jobs = next(12) + 1, cap = next(10) + 1
    const durations = new Map(units.map((u, i) => [u.label, weights[i]]))
    commands.push(`bins ${jobs} ${cap} ${weights.join(",")}`)
    checks.push((line) =>
      assert.deepEqual(
        normalize(parse(line)),
        normalize(
          planExecutionBatches(units, { jobs, maxBatchSize: cap, durations }).map((bin) =>
            bin.map((u) => Number(u.key))
          )
        ),
        `bins trial=${trial}`
      )
    )
    const budget = next(5000), elapsed = next(10000)
    const economics = await openEconomicsStore({
      cacheBase: "/unused",
      boundary: "/unused",
      endpointKey: undefined,
      policy: { ...defaultAdaptiveRestoreOptions, persist: false }
    })
    const plan = economics.planHydration("k", "T", "L", 1, elapsed, { maxRestoreWaitMs: budget }, 2)
    commands.push(`budget ${budget} ${elapsed}`)
    checks.push((line) => assert.equal(Number(line), plan.budgetMs, `budget trial=${trial}`))
  }
  for (const known of [0, 1]) {
    for (const pipe of [0, 1]) {
      for (const valid of [0, 1]) {
        const rows = []
        if (known) rows.push(["stdout", "FAIL test/a.test.ts title"])
        rows.push([pipe ? "stdout" : "stderr", `❯ test/a.test.ts:${valid ? 1 : 0}:2`])
        const actual = attemptDetails(rows).frame !== undefined
        commands.push(`frame ${known} ${pipe} ${valid}`)
        checks.push((line) => assert.equal(line === "true", actual))
      }
    }
  }
  const economics = await openEconomicsStore({
    cacheBase: "/unused",
    boundary: "/unused",
    endpointKey: undefined,
    policy: { ...defaultAdaptiveRestoreOptions, persist: false }
  })
  economics.recordExecution({ key: "initial", target: "T", label: "L", durationMs: 100 })
  // Endpoint-free slow restore evidence supplies the same recovery counter.
  economics.recordSlowAbort("initial", "T", "L", 1000, 4096, 1)
  let streak = 0
  for (let i = 0; i < 36; i++) {
    const result = economics.planHydration(`new-${i}`, "T", "L", 1, 0, {}, 2)
    commands.push(`probe ${streak}`)
    checks.push((line) => assert.equal(line.split(",")[0] === "true", result.probe, `recovery step=${i}`))
    streak = streak >= 8 ? 0 : streak + 1
  }
  for (let i = 0; i < 200; i++) {
    const lengths = Array.from({ length: next(4) + 2 }, () => next(5))
    const digits = lengths.map((n) => "1".repeat(n)).join(",")
    const report = parseBenchmark(`name  hz min max mean p75 p99 rme samples\nwork  1 1 1 1 1 1 ±1% ${digits}`)
    const accepted = report[0]?.samples !== undefined
    commands.push(`group ${lengths.join(",")}`)
    checks.push((line) => assert.equal(line === "true", accepted, `group lengths=${lengths}`))
  }
  for (let i = 0; i < 200; i++) {
    const sizes = Array.from({ length: next(12) + 1 }, () => next(30))
    const chunks = sizes.map((n) => new Uint8Array(n)), limit = next(160), maxChunks = next(14)
    const declared = next(3) ? undefined : next(180)
    const body = new ReadableStream({
      start(c) {
        for (const chunk of chunks) c.enqueue(chunk)
        c.close()
      }
    })
    const response = new Response(body, {
      headers: declared === undefined ? {} : { "content-length": String(declared) }
    })
    const actual = await readBoundedStreamBytes(response, limit, maxChunks)
    commands.push(`stream ${limit} ${maxChunks} ${declared ?? "-"} ${sizes.join(",")}`)
    checks.push((line) => assert.equal(line === "true", actual !== undefined, `stream trial=${i}`))
  }
  for (let i = 0; i < 200; i++) {
    const choices = ["e", "rbin", "rtools/build", "a/usr/bin", "a/opt/tool/bin"]
    const encoded = Array.from({ length: next(15) + 1 }, () => choices[next(choices.length)])
    const env = { PATH: encoded.map((s) => s === "e" ? "" : s.slice(1)).join(delimiter) }
    anchorSearchPath(env, "/launch")
    commands.push(`anchor /launch ${encoded.join(",")}`)
    checks.push((line) => assert.equal(line, env.PATH.split(delimiter).filter(Boolean).join(";"), `anchor trial=${i}`))
  }
  for (let i = 0; i < 200; i++) {
    const endings = Array.from({ length: next(20) + 1 }, () => next(2) ? "C" : "L")
    const body = endings.map((x, j) => `const v${j}=${j}` + (x === "C" ? "\r\n" : "\n")).join("")
    const result = extractMarkdown("```ts\r\n" + body + "```\r\n", ["ts"])
    assert.equal(result.files.length, 1)
    const actual = result.files[0].content
    assert.ok(!actual.includes("\r"))
    commands.push(`endings ${endings.join("")}`)
    checks.push((line) => assert.equal(line, "L".repeat(actual.split("\n").length - 1), `line endings trial=${i}`))
  }
  const run = spawnSync("lean", ["--run", proof], {
    input: commands.join("\n") + "\n",
    encoding: "utf8",
    timeout: 60000,
    maxBuffer: 2 * 1024 * 1024
  })
  assert.equal(run.status, 0, run.stdout + "\n" + run.stderr)
  const lines = run.stdout.replace(/\r?\n$/, "").split("\n")
  assert.equal(lines.length, checks.length)
  for (let i = 0; i < lines.length; i++) checks[i](lines[i])
})
