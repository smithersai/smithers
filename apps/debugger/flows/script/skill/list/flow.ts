import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../../../src/catalog/Schemas.ts"

const payload = Schema.Struct({})
const success = Schemas.SkillList

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/script/skill/list", { payload, success })

export default Flow.make("script/skill/list", {
  description: 'List saved skills and the script each one runs.',
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
