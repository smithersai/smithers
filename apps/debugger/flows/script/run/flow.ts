import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../../src/catalog/Schemas.ts"

const payload = Schema.Struct({ id: Schema.String, revision: Schema.optionalKey(Schema.Number), input: Schema.optionalKey(Schema.String), wait: Schema.optionalKey(Schema.Boolean) })
const success = Schemas.Started

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/script/run", { payload, success })

export default Flow.make("script/run", {
  description: "Start a durable run of a saved script and return its run id at once. input is the script's payload as JSON text; wait holds the call until the run settles.",
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
