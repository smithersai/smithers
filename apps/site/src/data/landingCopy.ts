const fixDefinition = `const Normalize = Action.make("fix/Normalize", {
  payload: { source: Schema.String },
  success: Schema.String,
  implementationVersion: "normalize/v1",
  idempotencyKey: ({ source }) => source
})

export const NormalizeLive = Normalize.toLayer(
  ({ source }) => Effect.succeed(source.trim() + "\\n"),
  { implementationVersion: "normalize/v1" }
)

const Fix = Flow.make("fix", {
  description: "Normalize the proposed edit before review.",
  capabilities: [],
  effects: { reads: [], writes: [], mode: "hermetic", onConflict: "fail" },
  payload: { source: Schema.String },
  success: Schema.String,
  body: Plan.Node.capture(
    { action: Normalize.name },
    (payload) => Normalize.call(payload)
  )
})`

export const fixSource = `import { Action, Flow, Plan } from "@smthrs/flows"
import { Effect, Schema } from "effect"

${fixDefinition}

export default Fix`

export const landingCopy = {
  title: "Smithers 1.0",
  eyebrow: "Durable workflows with a build system's cache",
  headline: "Smithers 1.0",
  tagline: "Edit a coding-agent workflow and keep every completed step whose inputs didn't change. Inspect the plan before paying, resume after a crash, and prove CI speedups at the Linux syscall boundary.",
  sdk: {
    label: "SDK quickstart",
    filename: "fix.ts",
    code: `import { Action, Crypto, Engine, Flow, Interpreter, Plan } from "@smthrs/flows"
import { Effect, Layer, Schema } from "effect"

${fixDefinition}

const runtime = Interpreter.layerWithImplementations(Fix, NormalizeLive).pipe(
  Layer.provideMerge(Engine.FlowEngine.layerMemory),
  Layer.provideMerge(Crypto.WebCrypto.layer)
)

const result = await Effect.runPromise(
  Fix.execute({ source: "  const ready = true  " }, { executionId: "fix-demo" }).pipe(
    Effect.provide(runtime)
  )
)
console.log(result)`,
    note: "Install @smthrs/flows and effect in an ESM project, then run node fix.ts for an in-memory run.",
    href: "https://github.com/smithersai/smithers/blob/main/packages/smithers/flows/flow/docs/quickstart.md"
  },
  ci: {
    label: "smithers-ci",
    filename: "Linux shell",
    code: "bunx smithers-ci replay --commits 10 --out replay.html",
    note: "Run from a CI repository on Linux to compare baseline and cached runs.",
    href: "https://github.com/smithersai/smithers/blob/main/packages/ci/docs/reference/cli.md"
  },
  docs: { label: "Docs", href: "/docs/installation/" },
  source: { label: "Source", href: "https://github.com/smithersai/smithers" }
}
