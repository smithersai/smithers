import { Schema } from "effect"
import { canonicalSlug } from "./Repository.ts"

export const PrincipalType = Schema.Literals(["human", "agent"])
export type PrincipalType = typeof PrincipalType.Type

export const DriverPrincipal = Schema.Struct({
  type: PrincipalType,
  id: Schema.String,
  label: Schema.String,
})
export type DriverPrincipal = typeof DriverPrincipal.Type

export const DriverLease = Schema.Struct({
  driver: Schema.NullOr(DriverPrincipal),
  viewers: Schema.Array(DriverPrincipal),
  acquiredAt: Schema.NullOr(Schema.Number),
})
export type DriverLease = typeof DriverLease.Type

export const UserRole = Schema.Literals(["maintainer", "user"])
export type UserRole = typeof UserRole.Type

export const User = Schema.Struct({
  id: Schema.String,
  personId: Schema.optionalKey(Schema.String),
  login: Schema.String,
  avatarUrl: Schema.String,
  role: UserRole,
})
export type User = typeof User.Type

export const QuotaUsage = Schema.Struct({
  activeSandboxes: Schema.Number,
  maxSandboxes: Schema.Number,
  forksToday: Schema.Number,
  maxForksPerDay: Schema.Number,
  computeMinutesToday: Schema.Number,
  maxComputeMinutesPerDay: Schema.Number,
  unlimited: Schema.Boolean,
})
export type QuotaUsage = typeof QuotaUsage.Type

export const SessionInfo = Schema.Struct({
  authenticated: Schema.Boolean,
  user: Schema.NullOr(User),
  quota: Schema.NullOr(QuotaUsage),
  authMode: Schema.Literals(["github", "dev"]),
})
export type SessionInfo = typeof SessionInfo.Type

export const RepoRef = Schema.Struct({
  org: Schema.String,
  repo: Schema.String,
  defaultBranch: Schema.String,
})
export type RepoRef = typeof RepoRef.Type

export const CommitInfo = Schema.Struct({
  sha: Schema.String,
  message: Schema.String,
  author: Schema.String,
  branch: Schema.String,
  timestamp: Schema.Number,
})
export type CommitInfo = typeof CommitInfo.Type

export const SandboxKind = Schema.Literals(["empty", "repo"])
export type SandboxKind = typeof SandboxKind.Type

export const SandboxStatus = Schema.Literals(["starting", "ready", "sleeping", "stopping", "stopped", "recovery-required"])
export type SandboxStatus = typeof SandboxStatus.Type

export const Sandbox = Schema.Struct({
  id: Schema.String,
  kind: SandboxKind,
  repo: Schema.NullOr(RepoRef),
  branch: Schema.String,
  isMain: Schema.Boolean,
  parentSandboxId: Schema.NullOr(Schema.String),
  ownerId: Schema.String,
  ownerLogin: Schema.String,
  status: SandboxStatus,
  headCommit: Schema.NullOr(CommitInfo),
  commits: Schema.Array(CommitInfo),
  lease: DriverLease,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  storageHeadCommitId: Schema.optional(Schema.String),
  storageReadError: Schema.optional(Schema.Literals(["unavailable", "forbidden"])),
  stopOperationId: Schema.optional(Schema.String),
})
export type Sandbox = typeof Sandbox.Type

export const recoveryMessage = (sandbox: Sandbox): string => sandbox.repo
  ? "Recovery required. Only repository changes flushed to Hub can be restored."
  : "Recovery required. No container snapshot is available."

export const sandboxIsRunnable = (sandbox: Pick<Sandbox, "status"> | null | undefined): boolean =>
  sandbox !== null && sandbox !== undefined && sandbox.status !== "stopping" && sandbox.status !== "stopped" && sandbox.status !== "recovery-required"

export const ChangesetStatus = Schema.Literals(["capturing", "open", "merged", "closed"])
export type ChangesetStatus = typeof ChangesetStatus.Type

export const ChangesetSnapshot = Schema.Struct({
  snapshotId: Schema.String, repoId: Schema.String, sandboxId: Schema.String,
  sourceRef: Schema.String, baseCommitId: Schema.String, headCommitId: Schema.String,
  parentSnapshotId: Schema.optional(Schema.String),
})
export type ChangesetSnapshot = typeof ChangesetSnapshot.Type

export const ChangesetLandReceipt = Schema.Struct({
  operationId: Schema.String, repoId: Schema.String, snapshotId: Schema.String, sandboxId: Schema.String,
  baseCommitId: Schema.String, headCommitId: Schema.String, previousMainCommitId: Schema.String,
  landedCommitId: Schema.String, gitTreeOid: Schema.String, manifestSha256: Schema.String,
})
export type ChangesetLandReceipt = typeof ChangesetLandReceipt.Type

export const Changeset = Schema.Struct({
  id: Schema.String,
  repo: RepoRef,
  sandboxId: Schema.String,
  branch: Schema.String,
  baseBranch: Schema.String,
  parentChangesetId: Schema.NullOr(Schema.String),
  requestParentChangesetId: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.String,
  status: ChangesetStatus,
  commits: Schema.Array(CommitInfo),
  authorId: Schema.String,
  authorLogin: Schema.String,
  stackIndex: Schema.Number,
  createdAt: Schema.Number,
  mergedAt: Schema.NullOr(Schema.Number),
  storageSnapshot: Schema.optional(ChangesetSnapshot),
  landReceipt: Schema.optional(ChangesetLandReceipt),
})
export type Changeset = typeof Changeset.Type

export const OpenSandboxRequest = Schema.Struct({
  kind: SandboxKind,
  org: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
})
export type OpenSandboxRequest = typeof OpenSandboxRequest.Type

export const ForkSandboxRequest = Schema.Struct({
  sourceSandboxId: Schema.String,
  branch: Schema.optional(Schema.String),
})
export type ForkSandboxRequest = typeof ForkSandboxRequest.Type

/** The fork route takes the source sandbox from its path. */
export const ForkSandboxBody = Schema.Struct({ branch: Schema.optional(Schema.String) })

/** Omit `repos` for every repository the person can reach. An empty list is refused, not widened. */
export const HubTokenRequest = Schema.Struct({
  repos: Schema.optional(Schema.NonEmptyArray(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/)))),
})

export const CreateChangesetRequest = Schema.Struct({
  requestId: Schema.optional(Schema.String),
  sandboxId: Schema.String,
  title: Schema.String,
  parentChangesetId: Schema.optional(Schema.NullOr(Schema.String)),
})
export type CreateChangesetRequest = typeof CreateChangesetRequest.Type

export const RecordCommitRequest = Schema.Struct({
  sha: Schema.String,
  message: Schema.String,
  /** The hub fills in the person and the sandbox's branch when these are absent or empty. */
  author: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  timestamp: Schema.optional(Schema.Number),
})
export type RecordCommitRequest = typeof RecordCommitRequest.Type

export const SandboxExecRequest = Schema.Struct({
  command: Schema.String,
  timeoutMs: Schema.optional(Schema.Number),
})
export type SandboxExecRequest = typeof SandboxExecRequest.Type

export const SandboxExecResponse = Schema.Struct({
  exitCode: Schema.Number,
  output: Schema.String,
  durationMs: Schema.Number,
  /** Present when output passed the limit, so a partial log is never read as complete. */
  truncated: Schema.optionalKey(Schema.Literal(true)),
})
export type SandboxExecResponse = typeof SandboxExecResponse.Type

export const TerminalClientMessage = Schema.Union([
  Schema.Struct({ type: Schema.Literal("input"), data: Schema.String }),
  Schema.Struct({ type: Schema.Literal("resize"), cols: Schema.Number, rows: Schema.Number }),
  Schema.Struct({ type: Schema.Literal("claim_driver") }),
  Schema.Struct({ type: Schema.Literal("release_driver") }),
  Schema.Struct({ type: Schema.Literal("ping"), ts: Schema.Number }),
])
export type TerminalClientMessage = typeof TerminalClientMessage.Type

export const TerminalServerMessage = Schema.Union([
  Schema.Struct({ type: Schema.Literal("output"), data: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("replay"),
    data: Schema.String,
    cols: Schema.Number,
    rows: Schema.Number,
  }),
  Schema.Struct({
    type: Schema.Literal("lease"),
    lease: DriverLease,
    youAreDriver: Schema.Boolean,
    canDrive: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("commit"),
    sandboxId: Schema.String,
    commit: CommitInfo,
  }),
  Schema.Struct({
    type: Schema.Literal("status"),
    status: SandboxStatus,
    message: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("error"),
    code: Schema.String,
    message: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("pong"), ts: Schema.Number }),
])
export type TerminalServerMessage = typeof TerminalServerMessage.Type

export const repoSlug = (org: string, repo: string): string =>
  canonicalSlug(org, repo) ?? `${org.trim().toLowerCase()}/${repo.trim().toLowerCase().replace(/\.git$/, "")}`
