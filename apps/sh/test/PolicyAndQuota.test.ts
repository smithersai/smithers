import { repositoryAdmission } from "../worker/RepositoryAdmission.ts"
import { Effect, Result } from "effect"
import { describe, expect, it } from "vitest"
import type { User } from "../src/protocol/Schemas.ts"
import { HubCore, makeMemoryHubStore } from "../worker/HubCore.ts"
import { canDriveSandbox, requireUser } from "../worker/Policy.ts"

const maintainer: User = {
  id: "gh:1",
  login: "will",
  avatarUrl: "",
  role: "maintainer",
}

const contributor: User = {
  id: "gh:2",
  login: "alice",
  avatarUrl: "",
  role: "user",
}

describe("Policy, Permissions, and Non-Maintainer Quotas", () => {
  it("releases active slots for withdrawn repositories while retaining fork usage and stored work", async () => {
    const store = makeMemoryHubStore()
    const now = () => Date.UTC(2026, 10, 30)
    const admitted = new HubCore({ store, now, admission: repositoryAdmission("example/project") })
    const withdrawn = new HubCore({ store, now })
    const main = await Effect.runPromise(admitted.openSandbox(contributor, { kind: "repo", org: "example", repo: "project" }))
    const fork = await Effect.runPromise(admitted.forkSandbox(contributor, { sourceSandboxId: main.id }))
    await Effect.runPromise(admitted.openSandbox(contributor, { kind: "empty" }))
    expect(await Effect.runPromise(admitted.quotaOf(contributor))).toMatchObject({ activeSandboxes: 2, forksToday: 1 })
    expect(await Effect.runPromise(withdrawn.quotaOf(contributor))).toMatchObject({ activeSandboxes: 1, forksToday: 1 })
    expect(await Effect.runPromise(withdrawn.listSandboxes(contributor))).toHaveLength(1)
    expect(await Effect.runPromise(store.getSandbox(fork.id))).toEqual(fork)
  })

  it("requires GitHub login for sandbox usage", async () => {
    const res = await Effect.runPromise(Effect.result(requireUser(null)))
    expect(Result.isFailure(res)).toBe(true)
    if (Result.isFailure(res)) {
      expect(res.failure._tag).toBe("UnauthorizedError")
    }
  })

  it("allows only maintainers to drive and commit on main, while non-maintainers view and fork", async () => {
    const hub = new HubCore({ admission: repositoryAdmission("smithersai/smithers,smithersai/zmux"), store: makeMemoryHubStore() })

    const mainSb = await Effect.runPromise(
      hub.openSandbox(contributor, { kind: "repo", org: "smithersai", repo: "smithers" }),
    )
    expect(mainSb.isMain).toBe(true)
    expect(canDriveSandbox(maintainer, mainSb)).toBe(true)
    expect(canDriveSandbox(contributor, mainSb)).toBe(false)

    // Non-maintainer cannot commit directly on main
    const blockedCommit = await Effect.runPromise(
      Effect.result(
        hub.recordCommit(contributor, mainSb.id, {
          sha: "abc1234",
          message: "nope",
          author: contributor.login,
          branch: "main",
        }),
      ),
    )
    expect(Result.isFailure(blockedCommit)).toBe(true)
    if (Result.isFailure(blockedCommit)) {
      expect(blockedCommit.failure._tag).toBe("ForbiddenError")
    }

    // A maintainer's commit label needs a receipt from storage too.
    await expect(Effect.runPromise(hub.recordCommit(maintainer, mainSb.id, {
      sha: "deadbeef", message: "feat: initial", author: maintainer.login, branch: "main",
    }))).rejects.toMatchObject({ _tag: "ChangesetConflictError" })
    expect((await Effect.runPromise(hub.getSandbox(mainSb.id))).headCommit).toBeNull()

    // Anyone can fork main into their own writable sandbox
    const forked = await Effect.runPromise(
      hub.forkSandbox(contributor, { sourceSandboxId: mainSb.id, branch: "alice/fix" }),
    )
    expect(forked.isMain).toBe(false)
    expect(forked.parentSandboxId).toBe(mainSb.id)
    expect(canDriveSandbox(contributor, forked)).toBe(true)

    // Contributor can commit in their forked sandbox
    const forkCommit = await Effect.runPromise(
      hub.recordCommit(contributor, forked.id, {
        sha: "cafe0001",
        message: "fix: terminal resize",
        author: contributor.login,
        branch: forked.branch,
      }),
    )
    expect(forkCommit.sandbox.commits.map((c) => c.sha)).toEqual(["cafe0001"])
  })

  it("enforces active sandbox and daily fork quotas for non-maintainers, and frees quota on stop", async () => {
    const hub = new HubCore({ admission: repositoryAdmission("smithersai/smithers,smithersai/zmux"),
      store: makeMemoryHubStore(),
      limits: { maxSandboxes: 2, maxForksPerDay: 3, maxComputeMinutesPerDay: 60 },
    })

    const mainSb = await Effect.runPromise(
      hub.openSandbox(contributor, { kind: "repo", org: "smithersai", repo: "zmux" }),
    )
    const fork1 = await Effect.runPromise(
      hub.forkSandbox(contributor, { sourceSandboxId: mainSb.id, branch: "f1" }),
    )
    await Effect.runPromise(
      hub.forkSandbox(contributor, { sourceSandboxId: mainSb.id, branch: "f2" }),
    )

    // 3rd active sandbox hits non-maintainer quota
    const overLimit = await Effect.runPromise(
      Effect.result(hub.forkSandbox(contributor, { sourceSandboxId: mainSb.id, branch: "f3" })),
    )
    expect(Result.isFailure(overLimit)).toBe(true)
    if (Result.isFailure(overLimit)) {
      expect(overLimit.failure._tag).toBe("QuotaExceededError")
    }

    // Stopping one frees active sandbox slot
    const pendingStop = await Effect.runPromise(hub.requestStopSandbox(contributor, fork1.id))
    expect((await Effect.runPromise(hub.quotaOf(contributor))).activeSandboxes).toBe(2)
    await Effect.runPromise(hub.finalizeStopSandbox(contributor, fork1.id, { sandboxId: fork1.id, operationId: pendingStop.stopOperationId!, checkpointKind: "pristine", checkpointId: "pristine", computeStopped: true }))
    const fork3 = await Effect.runPromise(
      hub.forkSandbox(contributor, { sourceSandboxId: mainSb.id, branch: "f3" }),
    )
    expect(fork3.branch).toBe("f3")

    // Maintainers are unlimited
    for (let i = 0; i < 4; i++) {
      await Effect.runPromise(
        hub.forkSandbox(maintainer, { sourceSandboxId: mainSb.id, branch: `m-${i}` }),
      )
    }
    const mQuota = await Effect.runPromise(hub.quotaOf(maintainer))
    expect(mQuota.unlimited).toBe(true)
  })
})
