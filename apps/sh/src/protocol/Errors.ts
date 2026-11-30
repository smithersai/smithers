import { Data } from "effect"

export class UnauthorizedError extends Data.TaggedError("UnauthorizedError")<{
  readonly message: string
}> {}

export class ForbiddenError extends Data.TaggedError("ForbiddenError")<{
  readonly code: string
  readonly message: string
}> {}

export class QuotaExceededError extends Data.TaggedError("QuotaExceededError")<{
  readonly metric: "activeSandboxes" | "forksToday" | "computeMinutesToday"
  readonly current: number
  readonly limit: number
  readonly message: string
}> {}

export class NotDriverError extends Data.TaggedError("NotDriverError")<{
  readonly currentDriver: string | null
  readonly message: string
}> {}

export class SandboxNotFoundError extends Data.TaggedError("SandboxNotFoundError")<{
  readonly sandboxId: string
}> {}

export class ChangesetNotFoundError extends Data.TaggedError("ChangesetNotFoundError")<{
  readonly changesetId: string
}> {}

export class ChangesetConflictError extends Data.TaggedError("ChangesetConflictError")<{
  readonly message: string
}> {}

export class HubTransportError extends Data.TaggedError("HubTransportError")<{
  readonly code?: string
  readonly status?: number
  readonly retryAtMs?: number
  readonly message: string
}> {}

export type ShError =
  | UnauthorizedError
  | ForbiddenError
  | QuotaExceededError
  | NotDriverError
  | SandboxNotFoundError
  | ChangesetNotFoundError
  | ChangesetConflictError
  | HubTransportError
