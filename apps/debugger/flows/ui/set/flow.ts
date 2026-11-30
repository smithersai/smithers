import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"

const payload = Schema.Struct({ enabled: Schema.Boolean })
const success = Schema.Struct({ enabled: Schema.Boolean, url: Schema.NullOr(Schema.String) })

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/ui/set", { payload, success })

export default Flow.make("ui/set", {
  description: 'Turn the debugger UI on or off. Commands behave the same either way.',
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
