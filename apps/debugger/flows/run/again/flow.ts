import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../../src/catalog/Schemas.ts"

const payload = Schema.Struct({ run: Schema.String })
const success = Schemas.Started

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/run/again", { payload, success })

export default Flow.make("run/again", {
  description: "Run a root run's script again: the same revision with the same input, as a new run.",
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
