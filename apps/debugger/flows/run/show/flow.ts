import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../../src/catalog/Schemas.ts"

const payload = Schema.Struct({ run: Schema.String })
const success = Schemas.RunView

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/run/show", { payload, success })

export default Flow.make("run/show", {
  description: "Show one run as a debugger does: the stack from the script's root run down to this one, each step's source line, attempts, result and failure, and the journal. Pass a step's childRunId to step into that child.",
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
