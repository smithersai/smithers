/**
 * The guide's `fix.ts` with a real second step: `RunTests` starts a real
 * `node --test` over two files in the workspace and declares both, with their
 * content digests, as its `readSet`, so the engine keys its result by their
 * contents.
 *
 * `guide-change-a-flow.test.ts` runs this file as a child process, once per
 * act. `AHA_WORKSPACE` is the workspace root and `AHA_STEPS=3` is the edit
 * that appends `WriteReport` to the flow.
 */
import { Action, Flow, Graph, Interpreter, Plan } from "@smthrs/flows"
import { NodeRuntime } from "@smthrs/platform-node"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as References from "effect/References"
import * as Schema from "effect/Schema"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const workspaceRoot = resolve(process.env.AHA_WORKSPACE ?? "workspace")

/** A workspace file a step reads, declared with the SHA-256 of its contents. */
const measured = (path: string) => ({
  path,
  digest: createHash("sha256").update(readFileSync(resolve(workspaceRoot, path))).digest("hex")
})

const noFiles = { readSet: [], writeSet: [], boundaryMode: "hard" } as const

// A step a later run may reuse says which code produced its result. Change
// the code, change the version, here and in `toLayer`.
const version = { implementationVersion: "1" } as const

const MakePlan = Action.make("fix/MakePlan", {
  payload: { issue: Schema.String },
  success: Schema.String,
  idempotencyKey: (input) => JSON.stringify(input),
  fileBoundary: noFiles,
  ...version
})

const RunTests = Action.make("fix/RunTests", {
  payload: { plan: Schema.String, command: Schema.String },
  success: Schema.String,
  idempotencyKey: (input) => JSON.stringify(input),
  // The files the tests read, each with the digest of its contents. The
  // digests are part of the step's key, so editing either file runs the step
  // again, and the engine measures both files itself before it serves a
  // recorded result. A glob here would switch reuse off: the step would run
  // on every run.
  fileBoundary: { readSet: [measured("sum.mjs"), measured("sum.test.mjs")], writeSet: [], boundaryMode: "hard" },
  ...version
})

const WriteReport = Action.make("fix/WriteReport", {
  payload: { result: Schema.String },
  success: Schema.String,
  idempotencyKey: (input) => JSON.stringify(input),
  fileBoundary: noFiles,
  ...version
})

const then = Plan.Node.bindPlanned

const command = "node --test sum.test.mjs"

// The edit the demo makes: with `AHA_STEPS=3` the flow ends in `WriteReport`.
const reports = process.env.AHA_STEPS === "3"

const Fix = Flow.make("fix/Fix", {
  payload: { issue: Schema.String },
  success: Schema.String,
  body: (input) => {
    const tested = MakePlan.call(input).pipe(then((plan) => RunTests.call({ plan, command })))
    return reports ? tested.pipe(then((result) => WriteReport.call({ result }))) : tested
  }
})

const input = { issue: process.env.ISSUE ?? "#42" }

const planned = Graph.nodes(Graph.build(Fix, input)).flatMap((node) =>
  node.ast._tag === "ActionCall" ? [node.ast.action] : []
)

if (process.argv.includes("--plan")) {
  for (const step of planned) console.log(`will run  ${step}`)
  console.log(`${planned.length} steps planned. Nothing has run.`)
  process.exit(0)
}

let ran = 0
const work = (step: string, result: () => string) =>
  Effect.sync(() => {
    ran++
    console.log(`ran       ${step}`)
    return result()
  })

// The real work: a `node --test` child process in the workspace.
const runTests = (): string => {
  const tests = spawnSync(process.execPath, ["--test", "sum.test.mjs"], { cwd: workspaceRoot, encoding: "utf8" })
  return tests.status === 0 ? `${command} passed` : `${command} failed with exit code ${tests.status}`
}

const flows = Interpreter.layer(Fix).pipe(
  Layer.provideMerge(MakePlan.toLayer(({ issue }) => work("fix/MakePlan", () => `plan for ${issue}`), version)),
  Layer.provideMerge(RunTests.toLayer(({ plan }) => work("fix/RunTests", () => `${runTests()}: ${plan}`), version)),
  Layer.provideMerge(WriteReport.toLayer(({ result }) => work("fix/WriteReport", () => `report: ${result}`), version)),
  Layer.provideMerge(Action.layerImplementations),
  Layer.provideMerge(Action.layerCacheEnvironment({ layers: ["node@26", "fix@1"], capabilities: {} }))
)

const host = NodeRuntime.layerHost(
  { filename: `${workspaceRoot}/.flows/engine.db`, workspaceRoot, owner: { hostId: "fix" } },
  flows
)

const result = await Effect.runPromise(
  Fix.execute(input).pipe(
    Effect.provide(host),
    Effect.scoped,
    // A script prints its own lines only: the engine's INFO records stay off the terminal.
    Effect.provideService(References.MinimumLogLevel, "Warn")
  )
)
console.log(`result    ${result}`)
console.log(`${ran} of ${planned.length} steps ran`)
process.exit(result.includes(" failed with exit code ") ? 1 : 0)
