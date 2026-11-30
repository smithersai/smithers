import { Action, Flow } from "@smthrs/flow"
import * as Schema from "effect/Schema"
import * as Schemas from "../../../../src/catalog/Schemas.ts"

const payload = Schema.Struct({ name: Schema.String, description: Schema.String, instructions: Schema.String, script: Schema.String, revision: Schema.optionalKey(Schema.Number) })
const success = Schemas.SkillSaved

/** The one step this command is. The debugger's host implements it. */
export const Handle = Action.make("debugger/script/skill/save", { payload, success })

export default Flow.make("script/skill/save", {
  description: 'Save or revise a skill: a name, a description, instructions, and the saved script that does the work. Each save is a new skill revision; pin a script revision or follow the latest.',
  modelInvocable: true,
  payload,
  success,
  body: (input) => Handle.call(input)
})
