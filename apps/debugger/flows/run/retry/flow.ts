import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"

const payload = Schema.Struct({ run: Schema.String, step: Schema.String })
const success = Schema.Struct({ runId: Schema.String, retryOf: Schema.String, step: Schema.String })

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/run/retry", { payload, success })

export default Flow.make("run/retry", {
  description: "Run a settled root run again from one of its steps, replaying the steps before it. step is the step's tag.",
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
