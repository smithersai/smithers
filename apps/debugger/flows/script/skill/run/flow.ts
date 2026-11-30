import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../../../src/catalog/Schemas.ts"

const payload = Schema.Struct({ name: Schema.String, input: Schema.optionalKey(Schema.String), wait: Schema.optionalKey(Schema.Boolean) })
const success = Schemas.Started

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/script/skill/run", { payload, success })

export default Flow.make("script/skill/run", {
  description: "Run a skill's script as a durable run. input is the script's payload as JSON text.",
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
