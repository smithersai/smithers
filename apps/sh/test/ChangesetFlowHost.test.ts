import { Effect, Result } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { HubTransportError, ChangesetConflictError } from "../src/protocol/Errors.ts"
import { makeNodeChangesetOperations } from "../src/server/NodeChangesetFlowHost.vibe"
import type { ChangesetJournal } from "../worker/ChangesetFlowHost.vibe"
import type { ChangesetOperationCallbacks, MergeChangesetInput } from "../worker/ChangesetService.ts"

const input: MergeChangesetInput = {
  user: { id: "gh:1", login: "will", avatarUrl: "", role: "maintainer" },
  changesetId: "change", operationId: "merge-change-snapshot",
  snapshot: { snapshotId: "snapshot", repoId: "repo", sandboxId: "sandbox", sourceRef: "feature", baseCommitId: "base", headCommitId: "head" },
}
const receipt = { operationId: input.operationId, repoId: "repo", snapshotId: "snapshot", sandboxId: "sandbox", baseCommitId: "base", headCommitId: "head", previousMainCommitId: "base", landedCommitId: "landed", gitTreeOid: "tree", manifestSha256: "manifest" }
const journal = (): ChangesetJournal => {
  const rows = new Map<string, string>()
  return {
    get: (key) => Effect.sync(() => rows.get(key) ?? null),
    put: (key, value) => Effect.sync(() => { rows.set(key, value) }),
    compareAndSwap: (key, expected, value) => Effect.sync(() => {
      if ((rows.get(key) ?? null) !== expected) return false
      rows.set(key, value)
      return true
    }),
  }
}

describe("changeset durable host over real SQLite", () => {
  it("replays land after finalize failure and a new host, then replays completed finalize", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sh-merge-flow-"))
    try {
      let lands = 0
      let finalizes = 0
      const callbacks: ChangesetOperationCallbacks = {
        capture: () => Effect.succeed(input.snapshot),
        land: () => Effect.sync(() => { lands++; return receipt }),
        finalize: () => Effect.suspend(() => ++finalizes === 1
          ? Effect.fail(new HubTransportError({ code: "unavailable", message: "finalize unavailable" }))
          : Effect.void),
      }
      const state = journal()
      const open = () => Effect.runPromise(makeNodeChangesetOperations("test-host", join(directory, "journal.sqlite"), state, callbacks))
      const first = await open()
      const failure = await Effect.runPromise(Effect.result(first.merge(input)))
      expect(Result.isFailure(failure)).toBe(true)
      if (Result.isFailure(failure)) expect(failure.failure._tag).toBe("HubTransportError")
      expect(lands).toBe(1)
      const restarted = await open()
      expect(await Effect.runPromise(restarted.merge(input))).toEqual(receipt)
      expect(await Effect.runPromise(restarted.merge(input))).toEqual(receipt)
      expect(lands).toBe(1)
      expect(finalizes).toBe(2)
      const changedActor = await Effect.runPromise(Effect.result(restarted.merge({ ...input, user: { ...input.user, id: "gh:2" } })))
      expect(Result.isFailure(changedActor)).toBe(false)
      expect(lands).toBe(2)
    } finally { await rm(directory, { recursive: true, force: true }) }
  }, 60_000)

  it("allows a caller to retry a transient conflict without caching the refusal", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sh-merge-conflict-"))
    try {
      let lands = 0
      const host = await Effect.runPromise(makeNodeChangesetOperations("test-host", join(directory, "journal.sqlite"), journal(), {
        capture: () => Effect.succeed(input.snapshot),
        land: () => Effect.suspend(() => ++lands === 1 ? Effect.fail(new ChangesetConflictError({ message: "main moved" })) : Effect.succeed(receipt)),
        finalize: () => Effect.void,
      }))
      const refused = await Effect.runPromise(Effect.result(host.merge(input)))
      expect(Result.isFailure(refused)).toBe(true)
      expect(await Effect.runPromise(host.merge(input))).toEqual(receipt)
      expect(lands).toBe(2)
    } finally { await rm(directory, { recursive: true, force: true }) }
  }, 60_000)
  it("replays the land receipt after interruption before finalize", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sh-merge-interrupt-"))
    try {
      let lands = 0
      let finalizes = 0
      const state = journal()
      const callbacks: ChangesetOperationCallbacks = {
        capture: () => Effect.succeed(input.snapshot),
        land: () => Effect.sync(() => { lands++; return receipt }),
        finalize: () => Effect.suspend(() => ++finalizes === 1 ? Effect.interrupt : Effect.void),
      }
      const open = () => Effect.runPromise(makeNodeChangesetOperations("test-host", join(directory, "journal.sqlite"), state, callbacks))
      const first = await open()
      await Effect.runPromiseExit(first.merge(input))
      const restarted = await open()
      expect(await Effect.runPromise(restarted.merge(input))).toEqual(receipt)
      expect(lands).toBe(1)
      expect(finalizes).toBe(2)
    } finally { await rm(directory, { recursive: true, force: true }) }
  }, 60_000)

})
