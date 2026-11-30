import { Schema } from "effect"

/** Public status only: source bytes and credentials never cross this boundary. */
export const RepositorySourceStatus = Schema.Struct({
  state: Schema.Literals(["unadded", "existing", "requested", "importing", "failed", "ready"]),
  canAdd: Schema.Boolean,
  canResume: Schema.Boolean,
  workspaceAvailable: Schema.optional(Schema.Boolean),
  requestId: Schema.optional(Schema.String),
  sourceCommitOid: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  retryable: Schema.optional(Schema.Boolean),
  retryAtMs: Schema.optional(Schema.Number),
})
export type RepositorySourceStatus = typeof RepositorySourceStatus.Type
