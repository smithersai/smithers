import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../../src/catalog/Schemas.ts"

const payload = Schema.Struct({ id: Schema.String, source: Schema.String, note: Schema.optionalKey(Schema.String) })
const success = Schemas.SaveResult

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/script/save", { payload, success })

export default Flow.make("script/save", {
  description: 'Save a Smithers script written in VibeLang under a stable id. Each save whose text changed and compiles becomes a new revision; otherwise it returns diagnostics with line numbers and saves nothing.',
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
