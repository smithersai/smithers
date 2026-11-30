import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"

const payload = Schema.Struct({ run: Schema.String })
const success = Schema.Struct({ runId: Schema.String, cancelRequested: Schema.Boolean })

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/run/cancel", { payload, success })

export default Flow.make("run/cancel", {
  description: 'Ask the engine to cancel a run that is in flight.',
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
