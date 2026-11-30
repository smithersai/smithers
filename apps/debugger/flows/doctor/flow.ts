import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../src/catalog/Schemas.ts"

const payload = Schema.Struct({})
const success = Schemas.Doctor

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/doctor", { payload, success })

export default Flow.make("doctor", {
  description: 'Report what this debugger is running: its URL, engine, counts of scripts, skills and runs, and what scripts are allowed to reach. Holds no secret.',
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
