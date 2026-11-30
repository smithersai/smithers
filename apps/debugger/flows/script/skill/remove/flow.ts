import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"

const payload = Schema.Struct({ name: Schema.String })
const success = Schema.Struct({ name: Schema.String, removed: Schema.Boolean })

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/script/skill/remove", { payload, success })

export default Flow.make("script/skill/remove", {
  description: 'Remove a saved skill. Its script stays.',
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
