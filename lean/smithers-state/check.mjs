// The gate for this project. Run it with Node, the pinned Lean on the path and the workspace installed.
//
//   node check.mjs           check everything, change nothing
//   node check.mjs --write   write the receipts, after a change to a model, an oracle or a trace generator
//   node check.mjs --reread  record the sources as read, after comparing each stale one with its model
import { ok, strictEqual } from "node:assert"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { modelDigest, readingDigest } from "./digest.mjs"

const root = import.meta.dirname
const repository = join(root, "../..")
const mode = process.argv[2]
ok([undefined, "--write", "--reread"].includes(mode), `Unknown option ${mode}`)

const oracles = [
  {
    main: "Main.lean",
    executable: "oracle",
    suite: "packages/smithers/app-state",
    test: "test/DifferentialFuzz.test.ts",
    receipt: "test/fixtures/lean-oracle-receipt.jsonl"
  },
  {
    main: "ShardMain.lean",
    executable: "shard-oracle",
    suite: "packages/smithers/flows/sync",
    test: "test/ShardServer.lean-diff.test.ts",
    receipt: "test/fixtures/lean-shard-receipt.jsonl"
  }
]

// Hand-written models. A change to a source they restate makes them say something about code that is gone.
const readingsFile = join(root, "readings.json")
const readings = JSON.parse(readFileSync(readingsFile, "utf8"))
const found = readings.map((reading) => {
  const source = readFileSync(join(repository, reading.source), "utf8")
  const names = Object.keys(reading.declarations)
  return { ...reading, declarations: Object.fromEntries(names.map((name) => [name, readingDigest(source, name)])) }
})
if (mode === "--reread") {
  writeFileSync(readingsFile, `${JSON.stringify(found, null, 2)}\n`)
} else {
  const stale = found.flatMap(({ declarations, model, source }, index) =>
    Object.entries(declarations).filter(([name, digest]) => digest !== readings[index].declarations[name])
      .map(([name]) => `${name} in ${source} changed since ${model} was written from it.`)
  )
  ok(
    stale.length === 0,
    `${stale.join("\n")}\nCompare each with its model, correct the model, then run node check.mjs --reread`
  )
}
console.log(`${found.flatMap(({ declarations }) => Object.keys(declarations)).length} source readings are current`)

// `lake` beside `$LEAN` when a caller names one; otherwise elan or the unpacked release on the path.
const lake = process.env.LEAN ? join(dirname(process.env.LEAN), "lake") : "lake"
const lakeRun = (args, options = {}) =>
  execFileSync(lake, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, ...options })
const pinned = readFileSync(join(root, "lean-toolchain"), "utf8").trim().split(":v")[1]
const version = lakeRun(["env", "lean", "--version"])
ok(version.includes(`version ${pinned},`), `This project pins Lean ${pinned}, not ${version}`)

lakeRun(["build", "--wfail"], { stdio: "inherit" })
const declared = readdirSync(join(root, "SmithersState")).filter((file) => file.endsWith(".lean")).sort()
const imported = [...readFileSync(join(root, "SmithersState.lean"), "utf8").matchAll(/^import SmithersState\.(\w+)$/gm)]
strictEqual(
  imported.map(([, name]) => `${name}.lean`).sort().join(),
  declared.join(),
  "SmithersState.lean must import every model"
)
console.log(lakeRun(["env", "lean", "-DwarningAsError=true", "Audit.lean"]).trim())

const scratch = mkdtempSync(join(tmpdir(), "smithers-state-"))
try {
  for (const { executable, main, receipt, suite, test } of oracles) {
    const traces = join(scratch, `${executable}.jsonl`)
    const cwd = join(repository, suite)
    // The suite writes its traces as it loads. One of its tests runs; the rest compare with the receipt checked here.
    execFileSync("pnpm", ["exec", "vitest", "run", test, "--coverage.enabled=false", "-t", "is deterministic"], {
      cwd,
      env: { ...process.env, LEAN_WRITE_TRACES: traces },
      stdio: ["ignore", "ignore", "inherit"]
    })
    const lines = execFileSync(join(root, ".lake/build/bin", executable), {
      input: readFileSync(traces),
      encoding: "utf8",
      maxBuffer: 1 << 28
    }).trimEnd().split("\n")
    const trailer = { ...JSON.parse(lines.pop()), modelSha256: modelDigest(main) }
    const answer = `${[...lines, JSON.stringify(trailer)].join("\n")}\n`
    const path = join(cwd, receipt)
    const stale = `Stale ${suite}/${receipt}. Run node check.mjs --write and review the change`
    if (mode === "--write") writeFileSync(path, answer)
    else ok(readFileSync(path, "utf8") === answer, stale)
    console.log(`${main}: ${lines.length} traces ${mode === "--write" ? "written" : "agree with their receipt"}`)
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
