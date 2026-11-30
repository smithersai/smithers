import { repositoryAdmission } from "../worker/RepositoryAdmission.ts"
import { Effect, Result } from "effect"
import { describe, expect, it } from "vitest"
import type { User } from "../src/protocol/Schemas.ts"
import { HubCore, makeMemoryHubStore } from "../worker/HubCore.ts"

const maintainer: User = { id: "gh:1", login: "will", avatarUrl: "", role: "maintainer" }
const contributor: User = { id: "gh:2", login: "alice", avatarUrl: "", role: "user" }

describe("Stacked Changesets and Commit-on-Sandbox = Commit-on-Hub", () => {
  it("infers stack relationships across forked sandboxes, enforces stack-order merges, and lands commits on main", async () => {
    const hub = new HubCore({ admission: repositoryAdmission("smithersai/smithers"),
      store: makeMemoryHubStore(),
      limits: { maxSandboxes: 5, maxForksPerDay: 10, maxComputeMinutesPerDay: 120 },
    })

    const mainSb = await Effect.runPromise(
      hub.openSandbox(maintainer, { kind: "repo", org: "smithersai", repo: "smithers" }),
    )

    // Fork 1 from main + commit + changeset 1
    const fork1 = await Effect.runPromise(
      hub.forkSandbox(contributor, { sourceSandboxId: mainSb.id, branch: "alice/part-1" }),
    )
    await Effect.runPromise(
      hub.recordCommit(contributor, fork1.id, {
        sha: "c1000001",
        message: "feat: part 1",
        author: contributor.login,
        branch: fork1.branch,
      }),
    )
    const cs1 = await Effect.runPromise(
      hub.createChangeset(contributor, { sandboxId: fork1.id, title: "Part 1: base layer" }),
    )
    expect(cs1.stackIndex).toBe(0)
    expect(cs1.baseBranch).toBe("main")

    // Additional commit in fork1 automatically updates open changeset 1 on the hub
    await Effect.runPromise(
      hub.recordCommit(contributor, fork1.id, {
        sha: "c1000002",
        message: "test: part 1",
        author: contributor.login,
        branch: fork1.branch,
      }),
    )

    // Fork 2 from fork1 -> automatically stacks on top of cs1!
    const fork2 = await Effect.runPromise(
      hub.forkSandbox(contributor, { sourceSandboxId: fork1.id, branch: "alice/part-2" }),
    )
    await Effect.runPromise(
      hub.recordCommit(contributor, fork2.id, {
        sha: "c2000001",
        message: "feat: part 2",
        author: contributor.login,
        branch: fork2.branch,
      }),
    )
    const cs2 = await Effect.runPromise(
      hub.createChangeset(contributor, { sandboxId: fork2.id, title: "Part 2: stacked layer" }),
    )
    expect(cs2.parentChangesetId).toBe(cs1.id)
    expect(cs2.stackIndex).toBe(1)
    expect(cs2.baseBranch).toBe("alice/part-1")

    // Non-maintainer cannot merge changesets
    const nonMaintainerMerge = await Effect.runPromise(
      Effect.result(hub.mergeChangeset(contributor, cs1.id)),
    )
    expect(Result.isFailure(nonMaintainerMerge)).toBe(true)

    // Maintainer cannot merge child before parent (stack order enforced)
    const outOfOrder = await Effect.runPromise(
      Effect.result(hub.mergeChangeset(maintainer, cs2.id)),
    )
    expect(Result.isFailure(outOfOrder)).toBe(true)
    if (Result.isFailure(outOfOrder)) {
      expect(outOfOrder.failure._tag).toBe("ChangesetConflictError")
    }

    // Merge cs1 -> commits land on main & cs2 restacks onto main
    const merged1 = await Effect.runPromise(hub.mergeChangeset(maintainer, cs1.id))
    expect(merged1.changeset.status).toBe("merged")
    expect(merged1.mainSandbox.commits.map((c) => c.sha)).toEqual(["c1000001", "c1000002"])

    const afterFirstMerge = await Effect.runPromise(hub.listChangesets("smithersai", "smithers"))
    const restackedCs2 = afterFirstMerge.find((c) => c.id === cs2.id)!
    expect(restackedCs2.baseBranch).toBe("main")

    // Now merge cs2 cleanly onto main
    const merged2 = await Effect.runPromise(hub.mergeChangeset(maintainer, cs2.id))
    expect(merged2.changeset.status).toBe("merged")
    expect(merged2.mainSandbox.commits.map((c) => c.sha)).toEqual([
      "c1000001",
      "c1000002",
      "c2000001",
    ])
  })
})
