import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"

const payload = Schema.Struct({})
const success = Schema.Struct({ guide: Schema.String })

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/script/guide", { payload, success })

export default Flow.make("script/guide", {
  description: 'Read this before writing a script: the rules a script follows, the save, run and inspect loop, and a complete example.',
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
