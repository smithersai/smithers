import { ChangesetConflictError } from "../src/protocol/Errors.ts"
import { repoSlug, type Changeset, type ChangesetLandReceipt, type CommitInfo, type Sandbox } from "../src/protocol/Schemas.ts"

export interface ReconcileChangesetMerge {
  readonly changesetId: string
  readonly receipt: ChangesetLandReceipt
  readonly expectedMainHead: string | null
  readonly landedCommit: CommitInfo
  readonly currentMainCommit: CommitInfo
  readonly mainSandboxId: string
  readonly now: number
}

/** Pure projection; hosts execute its writes in one atomic store transaction. */
export const reconcileChangesetMerge = (
  cs: Changeset | null,
  main: Sandbox | null,
  input: ReconcileChangesetMerge,
): { changeset: Changeset; mainSandbox: Sandbox } => {
  const fail = (message: string): never => { throw new ChangesetConflictError({ message }) }
  const snapshot = cs?.storageSnapshot
  const receipt = input.receipt
  if (!cs || !main || !snapshot) throw new ChangesetConflictError({ message: "Verified storage landing is missing." })
  if (!main.isMain || cs.id !== input.changesetId ||
      snapshot.snapshotId !== receipt.snapshotId || snapshot.repoId !== receipt.repoId ||
      snapshot.sandboxId !== receipt.sandboxId || snapshot.baseCommitId !== receipt.baseCommitId ||
      snapshot.headCommitId !== receipt.headCommitId ||
      (main.repo ? repoSlug(main.repo.org, main.repo.repo) : "") !== receipt.repoId ||
      receipt.operationId !== `land-${cs.id}-${snapshot.snapshotId}` ||
      input.landedCommit.sha !== receipt.landedCommitId ||
      !/^[a-f0-9]{40}$/.test(receipt.landedCommitId) || !/^[a-f0-9]{40}$/.test(receipt.gitTreeOid) ||
      !/^[a-f0-9]{64}$/.test(receipt.manifestSha256)) fail("Verified storage landing does not match this changeset.")
  if (cs.status !== "open" && !(cs.status === "merged" && cs.landReceipt?.operationId === receipt.operationId)) {
    fail("Changeset cannot be reconciled with this landing.")
  }
  // Compare the app projection observed BEFORE the authoritative storage read.
  // A different projection means another operation finalized while this one was reading.
  if ((main.storageHeadCommitId ?? null) !== input.expectedMainHead) fail("Main advanced during application reconciliation. Retry this operation.")
  const commits = [...main.commits]
  if (!commits.some((entry) => entry.sha === input.landedCommit.sha)) commits.push(input.landedCommit)
  if (!commits.some((entry) => entry.sha === input.currentMainCommit.sha)) commits.push(input.currentMainCommit)
  const updatedMain: Sandbox = {
    ...main, branch: input.currentMainCommit.branch,
    repo: main.repo ? { ...main.repo, defaultBranch: input.currentMainCommit.branch } : main.repo,
    headCommit: input.currentMainCommit, storageHeadCommitId: input.currentMainCommit.sha,
    commits,
    updatedAt: input.now,
  }
  return { changeset: { ...cs, repo: { ...cs.repo, defaultBranch: input.currentMainCommit.branch }, status: "merged", mergedAt: cs.mergedAt ?? input.now, landReceipt: receipt }, mainSandbox: updatedMain }
}
