const fixDefinition = `const noFiles = { readSet: [], writeSet: [], boundaryMode: "hard" } as const

const MakePlan = Action.make("fix/MakePlan", {
  payload: { issue: Schema.String },
  success: Schema.String,
  idempotencyKey: (input) => JSON.stringify(input),
  fileBoundary: noFiles,
  implementationVersion: "v1"
})

const RunTests = Action.make("fix/RunTests", {
  payload: { plan: Schema.String, testFile: Schema.String, reporter: Schema.String },
  success: Schema.String,
  error: Schema.String,
  idempotencyKey: (input) => JSON.stringify(input),
  fileBoundary: ({ testFile }) => ({
    readSet: [{ path: testFile, digest: digestOf(testFile) }],
    writeSet: [],
    boundaryMode: "hard"
  }),
  implementationVersion: "v1"
})

const then = Plan.Node.bindPlanned

const Fix = Flow.make("fix/Fix", {
  payload: { issue: Schema.String },
  success: Schema.String,
  body: (input) =>
    MakePlan.call(input).pipe(
      then((plan) => RunTests.call({ plan, testFile: "math.test.mjs", reporter: "spec" }))
    )
})`

export const fixSource = `import { Action, Flow, Plan } from "@smthrs/flows"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import * as Schema from "effect/Schema"

const digestOf = (file: string) =>
  createHash("sha256").update(readFileSync(resolve("workspace", file))).digest("hex")

${fixDefinition}

export default Fix`

export const landingCopy = {
  title: "Smithers 1.0",
  eyebrow: "Durable flows with a build system's cache",
  headline: "Smithers 1.0",
  tagline: "Edit a coding-agent flow and keep every completed step whose inputs and files did not change. Plan before paying, resume after a crash, and prove CI speedups at the Linux syscall boundary.",
  sdk: {
    label: "SDK quickstart",
    filename: "fix.ts",
    code: `import { Action, Flow, Graph, Interpreter, Plan } from "@smthrs/flows"
import { NodeRuntime } from "@smthrs/platform-node"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const workspaceRoot = resolve("workspace")
const digestOf = (file: string) =>
  createHash("sha256").update(readFileSync(resolve(workspaceRoot, file))).digest("hex")

${fixDefinition}

// Plan first: node fix.ts --plan prints 2 steps before any action runs.
const planned = Graph.nodes(Graph.build(Fix, { issue: "#42" }))
  .flatMap((n) => (n.ast._tag === "ActionCall" ? [n.ast.action] : []))
if (process.argv.includes("--plan")) {
  for (const step of planned) console.log(\`will run  \${step}\`)
  process.exit(0)
}

const flows = Interpreter.layer(Fix).pipe(
  Layer.provideMerge(MakePlan.toLayer(({ issue }) => Effect.succeed(\`plan for \${issue}\`), { implementationVersion: "v1" })),
  Layer.provideMerge(RunTests.toLayer(({ plan, testFile, reporter }) => Effect.suspend(() => {
    const run = spawnSync(process.execPath, ["--test", \`--test-reporter=\${reporter}\`, resolve(workspaceRoot, testFile)], { encoding: "utf8" })
    return run.status === 0 ? Effect.succeed(\`\${testFile} passed (\${reporter}): \${plan}\`) : Effect.fail(\`exit \${run.status}\`)
  }), { implementationVersion: "v1" })),
  Layer.provideMerge(Action.layerImplementations),
  Layer.provideMerge(Action.layerCacheEnvironment({ layers: ["node@26", "fix@1"], capabilities: {} }))
)

const host = NodeRuntime.layerHost({ filename: \`\${workspaceRoot}/.flows/engine.db\`, workspaceRoot, owner: { hostId: "fix" } }, flows)
console.log(await Effect.runPromise(Fix.execute({ issue: "#42" }).pipe(Effect.provide(host), Effect.scoped)))`,
    note: "Install @smthrs/platform-node@next @smthrs/flows@next effect@4.1.1 on Node 22.19+, add workspace/math.test.mjs, then run node fix.ts --plan and node fix.ts.",
    href: "https://github.com/smithersai/smithers/blob/main/packages/smithers/flows/docs/guides/change-a-flow-and-keep-the-work.md"
  },
  ci: {
    label: "smithers-ci",
    filename: "Linux shell",
    code: "bunx smithers-ci replay --commits 5 --out replay.html",
    note: "Replays recent commits in an isolated copy on Linux 5.19+ (smthrs-observe), exits 1 on mismatch, and reports slowdowns honestly.",
    href: "https://github.com/smithersai/smithers/blob/main/packages/ci/docs/reference/cli.md"
  },
  docs: { label: "Docs", href: "/docs/installation/" },
  source: { label: "Source", href: "https://github.com/smithersai/smithers" }
}
