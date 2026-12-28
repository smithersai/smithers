/**
 * Typed Effect error hierarchy for Layer 1 (`@smithers/hub`).
 */
import { Data } from "effect"

export class HubNotFoundError extends Data.TaggedError("HubNotFoundError")<{
  readonly kind: "repo" | "ref" | "commit" | "blob" | "sandbox" | "stack" | "store"
  readonly id: string
  readonly message: string
}> {}

export class HubPermissionError extends Data.TaggedError("HubPermissionError")<{
  readonly actor: string
  readonly repo: string
  readonly action: "read" | "write" | "land" | "admin"
  readonly ref?: string
  readonly message: string
}> {}

export class HubAuthError extends Data.TaggedError("HubAuthError")<{
  readonly reason: string
  readonly message: string
}> {}

export class HubConflictError extends Data.TaggedError("HubConflictError")<{
  readonly repo: string
  readonly ref?: string
  readonly expected?: string
  readonly actual?: string
  readonly conflicts?: ReadonlyArray<string>
  readonly message: string
}> {}

export class HubCorruptionError extends Data.TaggedError("HubCorruptionError")<{
  readonly expectedSha256: string
  readonly actualSha256: string
  readonly message: string
}> {}

export class HubStorageError extends Data.TaggedError("HubStorageError")<{
  readonly operation: string
  /** Set when the request caused the failure. Without it, storage failed and the caller can retry. */
  readonly reason?: "invalid_input" | "payload_too_large"
  readonly message: string
  readonly cause?: unknown
}> {}

export class HubInvalidInputError extends Data.TaggedError("HubInvalidInputError")<{
  /** Canonical verified candidate was rejected before any publication. */
  readonly code?: "verified_tree_candidate_rejected"
  readonly field: string
  readonly message: string
}> {}

export type HubError =
  | HubNotFoundError
  | HubPermissionError
  | HubAuthError
  | HubConflictError
  | HubCorruptionError
  | HubStorageError
  | HubInvalidInputError
