import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../../../src/catalog/Schemas.ts"

const payload = Schema.Struct({ name: Schema.String, revision: Schema.optionalKey(Schema.Number) })
const success = Schemas.OpenedSkill

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/script/skill/open", { payload, success })

export default Flow.make("script/skill/open", {
  description: "Read a skill's SKILL.md and its revision history.",
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
