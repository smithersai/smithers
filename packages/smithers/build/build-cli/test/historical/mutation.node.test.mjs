import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

// Synthetic regression controls; not reconstructed historical patches. Mutation
// exists only in a child module loader's memory. Production files stay untouched.
const cases = [
  [
    "cross-pipe frame association",
    "internal/FailedTestFiles.ts",
    "const pipe = pipes[stream]",
    "const pipe = pipes.stdout",
    "diagnostics"
  ],
  ["traversal path acceptance", "internal/FailedTestFiles.ts", "name.includes(\"..\")", "false", "diagnostics"],
  ["unbounded file inventory", "internal/FailedTestFiles.ts", "names.size >= 32", "names.size >= 64", "diagnostics"],
  [
    "UTF-16 instead of UTF-8 argv costs",
    "internal/GitPathspecBatches.ts",
    "Buffer.byteLength(pathspec, \"utf8\")",
    "pathspec.length",
    "pathspec"
  ],
  ["heap equal-weight instability", "internal/TestUnitSchedule.ts", "a < b)", "a > b)", "scheduling"],
  [
    "accept malformed assertions",
    "internal/TestUnitSchedule.ts",
    "!suite.assertionResults.every(validAssertion)",
    "false",
    "scheduling"
  ],
  [
    "late recovery probe",
    "internal/RemoteCacheEconomics.ts",
    ">= options.policy.probeEverySkips",
    "> options.policy.probeEverySkips",
    "economics"
  ],
  [
    "relative PATH re-anchored at package cwd",
    "Environment.ts",
    "NodePath.resolve(cwd, entry)",
    "NodePath.resolve(entry)",
    "environment"
  ],
  [
    "UTF-8 decoder discarded across chunks",
    "OutputStream.ts",
    "decoder.write(chunk)",
    "Buffer.from(chunk).toString(\"utf8\")",
    "output"
  ],
  [
    "response owner stripped",
    "internal/RemoteCacheTransport.ts",
    "return response",
    "return { status: response.status, headers: response.headers, body: response.body }",
    "transport"
  ],
  ["malformed thousands separators", "BenchReport.ts", "if (raw.includes(\",\") &&", "if (false &&", "benchmarks"]
]

test("eleven synthetic regressions are killed by behavioral assertions in production-code suites", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "buildcli-history-mutations-"))
  try {
    const hook = join(root, "hook.mjs")
    for (const [name, path, before, after, suite] of cases) {
      const url = new URL("../../src/" + path, import.meta.url).href
      const code =
        `import{registerHooks}from'node:module';registerHooks({load(url,context,next){const result=next(url,context);if(url!==${
          JSON.stringify(url)
        })return result;const source=Buffer.isBuffer(result.source)?result.source.toString():String(result.source);const before=${
          JSON.stringify(before)
        };if(!source.includes(before))throw Error('mutation anchor missing');process.stderr.write('HISTORICAL_MUTATION_APPLIED\\n');return {...result,source:source.replace(before,${
          JSON.stringify(after)
        })}}})`
      await writeFile(hook, code)
      const result = spawnSync(process.execPath, [
        "--expose-gc",
        "--import",
        hook,
        "--test",
        fileURLToPath(new URL(`./${suite}.node.test.mjs`, import.meta.url))
      ], {
        encoding: "utf8",
        timeout: 30000,
        maxBuffer: 1024 * 1024,
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"))
      })
      const output = result.stdout + result.stderr
      assert.equal(result.signal, null, `${name}: killed or timed out`)
      assert.match(output, /HISTORICAL_MUTATION_APPLIED/, name)
      assert.notEqual(result.status, 0, `${name}: survived`)
      assert.match(output, /ERR_ASSERTION|AssertionError/, `${name}: must fail an assertion, not module loading`)
      assert.doesNotMatch(output, /SyntaxError|mutation anchor missing/, name)
      t.diagnostic(`killed: ${name}`)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("Lean kernel rejects model that admits a frame from the wrong pipe", async () => {
  const root = await mkdtemp(join(tmpdir(), "buildcli-history-proof-control-"))
  try {
    const proof = await readFile(new URL("./Contracts.lean", import.meta.url), "utf8")
    const wrong = proof.replace("known && samePipe && valid", "known && valid")
    assert.notEqual(wrong, proof)
    const path = join(root, "Wrong.lean")
    await writeFile(path, wrong)
    const result = spawnSync("lean", ["-R", root, path], { encoding: "utf8", timeout: 30000 })
    assert.notEqual(result.status, 0)
    assert.match(result.stdout + result.stderr, /unsolved goals/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
