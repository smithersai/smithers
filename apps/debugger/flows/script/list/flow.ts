import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../../src/catalog/Schemas.ts"

const payload = Schema.Struct({})
const success = Schemas.ScriptList

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/script/list", { payload, success })

export default Flow.make("script/list", {
  description: 'List saved scripts with their latest revision and how many runs each has.',
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
