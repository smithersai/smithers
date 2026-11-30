import type { Effect } from "effect"
import type { ChangesetSnapshot, ChangesetLandReceipt, Sandbox, User } from "../src/protocol/Schemas.ts"
import type { ChangesetConflictError, ForbiddenError, HubTransportError } from "../src/protocol/Errors.ts"

export type ChangesetOperationError = ChangesetConflictError | ForbiddenError | HubTransportError
export interface CaptureChangesetInput {
  readonly user: User
  readonly sandbox: Sandbox
  readonly snapshotId: string
  readonly parentSnapshotId?: string
}
export interface MergeChangesetInput {
  readonly user: User
  readonly changesetId: string
  readonly snapshot: ChangesetSnapshot
  readonly operationId: string
}
export interface ChangesetOperationCallbacks {
  readonly capture: (input: CaptureChangesetInput) => Effect.Effect<ChangesetSnapshot, ChangesetOperationError>
  readonly land: (input: MergeChangesetInput) => Effect.Effect<ChangesetLandReceipt, ChangesetOperationError>
  readonly finalize: (input: MergeChangesetInput, receipt: ChangesetLandReceipt) => Effect.Effect<void, ChangesetOperationError>
}
/** Operations are supplied by the SDK durable flow host, never an app retry loop. */
export interface ChangesetOperations {
  readonly capture: ChangesetOperationCallbacks["capture"]
  readonly merge: (input: MergeChangesetInput) => Effect.Effect<ChangesetLandReceipt, ChangesetOperationError>
}
