/** The flow the /demo page shows open in its editor. */
export const fixSource = `import { Action, Flow, Plan } from "@smthrs/flows"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import * as Schema from "effect/Schema"

const digestOf = (file: string) =>
  createHash("sha256").update(readFileSync(resolve("workspace", file))).digest("hex")

const noFiles = { readSet: [], writeSet: [], boundaryMode: "hard" } as const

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
})

export default Fix`
