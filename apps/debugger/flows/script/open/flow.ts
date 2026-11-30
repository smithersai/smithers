import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../../src/catalog/Schemas.ts"

const payload = Schema.Struct({ id: Schema.String, revision: Schema.optionalKey(Schema.Number) })
const success = Schemas.OpenedScript

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/script/open", { payload, success })

export default Flow.make("script/open", {
  description: "Read a saved script's source and its revision history. Omit revision for the latest.",
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
