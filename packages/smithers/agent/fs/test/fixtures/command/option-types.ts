import { Schema } from "effect"

export default ({
  capabilities: [],
  effects: undefined,
  name: "options",
  description: "Referenced boolean, snake_case and array options.",
  input: Schema.Struct({
    args: Schema.optionalKey(Schema.Array(Schema.String)),
    force: Schema.optionalKey(Schema.Boolean.annotate({ identifier: "NamedFlag" })),
    issue_number: Schema.optionalKey(Schema.Int),
    ids: Schema.optionalKey(Schema.Array(Schema.Int)),
    labels: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String)))
  }),
  output: Schema.Void
} as const)
