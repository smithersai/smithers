import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../../src/catalog/Schemas.ts"

const payload = Schema.Struct({ script: Schema.optionalKey(Schema.String), limit: Schema.optionalKey(Schema.Number) })
const success = Schemas.RunList

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/run/list", { payload, success })

export default Flow.make("run/list", {
  description: 'List the runs started here, newest first, each with its script, revision and status.',
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
