/**
 * The shapes the debugger's commands return. The catalog's flows publish them
 * and the UI decodes with them, so both read one definition.
 */
import * as Schema from "effect/Schema"

export const Diagnostic = Schema.Struct({
  line: Schema.Number,
  column: Schema.Number,
  code: Schema.String,
  message: Schema.String
})

export const SaveResult = Schema.Struct({
  id: Schema.String,
  saved: Schema.Boolean,
  revision: Schema.NullOr(Schema.Number),
  digest: Schema.NullOr(Schema.String),
  diagnostics: Schema.Array(Diagnostic)
})

export const RevisionSummary = Schema.Struct({
  revision: Schema.Number,
  digest: Schema.String,
  savedAt: Schema.String,
  note: Schema.NullOr(Schema.String)
})

export const OpenedScript = Schema.Struct({
  id: Schema.String,
  revision: Schema.Number,
  digest: Schema.String,
  savedAt: Schema.String,
  note: Schema.NullOr(Schema.String),
  source: Schema.String,
  revisions: Schema.Array(RevisionSummary)
})

export const ScriptSummary = Schema.Struct({
  id: Schema.String,
  description: Schema.NullOr(Schema.String),
  revision: Schema.Number,
  savedAt: Schema.String,
  runs: Schema.Number,
  running: Schema.Number
})

export const ScriptList = Schema.Struct({ scripts: Schema.Array(ScriptSummary) })

export const Failure = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  step: Schema.NullOr(Schema.String),
  attempts: Schema.NullOr(Schema.Number)
})

export const Started = Schema.Struct({
  runId: Schema.String,
  scriptId: Schema.String,
  revision: Schema.Number,
  status: Schema.String,
  result: Schema.NullOr(Schema.String),
  failure: Schema.NullOr(Failure)
})

export const RunSummary = Schema.Struct({
  runId: Schema.String,
  scriptId: Schema.String,
  revision: Schema.Number,
  skill: Schema.NullOr(Schema.String),
  status: Schema.String,
  createdAtMs: Schema.Number,
  finishedAtMs: Schema.NullOr(Schema.Number)
})

export const RunList = Schema.Struct({ runs: Schema.Array(RunSummary) })

export const Attempt = Schema.Struct({
  attempt: Schema.Number,
  state: Schema.String,
  startedAtMs: Schema.Number,
  finishedAtMs: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  outcome: Schema.NullOr(Schema.String)
})

export const Step = Schema.Struct({
  nodeId: Schema.String,
  kind: Schema.Literals(["action", "child"]),
  tag: Schema.String,
  status: Schema.String,
  line: Schema.NullOr(Schema.Number),
  handlerLine: Schema.NullOr(Schema.Number),
  childRunId: Schema.NullOr(Schema.String),
  scheduledAtMs: Schema.Number,
  settledAtMs: Schema.NullOr(Schema.Number),
  output: Schema.NullOr(Schema.String),
  attempts: Schema.Array(Attempt)
})

export const Frame = Schema.Struct({
  runId: Schema.String,
  flow: Schema.String,
  status: Schema.String,
  line: Schema.NullOr(Schema.Number),
  callLine: Schema.NullOr(Schema.Number)
})

export const Event = Schema.Struct({
  seq: Schema.Number,
  type: Schema.String,
  atMs: Schema.Number,
  text: Schema.String
})

export const RunView = Schema.Struct({
  runId: Schema.String,
  rootRunId: Schema.String,
  scriptId: Schema.String,
  revision: Schema.Number,
  skill: Schema.NullOr(Schema.String),
  flow: Schema.String,
  status: Schema.String,
  createdAtMs: Schema.Number,
  startedAtMs: Schema.NullOr(Schema.Number),
  finishedAtMs: Schema.NullOr(Schema.Number),
  input: Schema.String,
  result: Schema.NullOr(Schema.String),
  failure: Schema.NullOr(Failure),
  stack: Schema.Array(Frame),
  steps: Schema.Array(Step),
  source: Schema.Struct({ text: Schema.String, line: Schema.NullOr(Schema.Number), endLine: Schema.NullOr(Schema.Number) }),
  events: Schema.Array(Event)
})

export const SkillSummary = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  revision: Schema.Number,
  script: Schema.String,
  scriptRevision: Schema.NullOr(Schema.Number)
})

export const SkillList = Schema.Struct({ skills: Schema.Array(SkillSummary) })

export const SkillSaved = Schema.Struct({
  name: Schema.String,
  revision: Schema.Number,
  script: Schema.String,
  scriptRevision: Schema.NullOr(Schema.Number)
})

export const OpenedSkill = Schema.Struct({
  name: Schema.String,
  revision: Schema.Number,
  description: Schema.String,
  script: Schema.String,
  scriptRevision: Schema.NullOr(Schema.Number),
  document: Schema.String,
  revisions: Schema.Array(Schema.Struct({
    revision: Schema.Number,
    savedAt: Schema.String,
    script: Schema.String,
    scriptRevision: Schema.NullOr(Schema.Number)
  }))
})

export const Doctor = Schema.Struct({
  url: Schema.NullOr(Schema.String),
  dataDir: Schema.String,
  ui: Schema.Boolean,
  node: Schema.String,
  engine: Schema.String,
  hostId: Schema.String,
  scripts: Schema.Number,
  skills: Schema.Number,
  runs: Schema.Struct({
    total: Schema.Number,
    running: Schema.Number,
    completed: Schema.Number,
    failed: Schema.Number,
    cancelled: Schema.Number
  }),
  capabilityRules: Schema.Number,
  scriptImports: Schema.Array(Schema.String),
  isolation: Schema.String
})
