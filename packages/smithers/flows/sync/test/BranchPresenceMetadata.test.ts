import { expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as RpcTest from "effect/rpc/RpcTest"
import * as Stream from "effect/Stream"
import * as BranchCommands from "../src/BranchCommands.ts"
import * as BranchIds from "../src/BranchIds.ts"
import * as BranchPresence from "../src/BranchPresence.ts"
import { type BranchId, Participant, type ParticipantId, ShareCapability, ShareClaims } from "../src/BranchProtocol.ts"
import { BranchRpcs } from "../src/BranchRpcs.ts"
import * as BranchServer from "../src/BranchServer.ts"
import * as BranchShare from "../src/BranchShare.ts"
import { SyncAuth } from "../src/SyncRpcs.ts"

const branchId = "branch-1" as BranchId
const identity = {
  branchId,
  participantId: "participant-1" as ParticipantId,
  displayName: "Ada",
  cursor: null
}
const claims = new ShareClaims({
  kid: "test",
  branchId,
  capabilityId: "capability-1",
  access: "write",
  issuedAtMs: 0,
  expiresAtMs: 60_000
})
const capability = new ShareCapability({ claims, signature: "test" })

// Signature checks are outside these tests, so every capability verifies.
const shareLayer = Layer.succeed(
  BranchShare.BranchShare,
  { verify: () => Effect.succeed(claims) } as never
)

for (const invalid of [{ watching: "" }, { for_member: "" }, { runId: "" }]) {
  const field = Object.keys(invalid)[0]
  it.effect(`refuses an empty ${field} with a typed error`, () =>
    Effect.gen(function*() {
      const presence = yield* BranchPresence.makeMemory()
      const announced = yield* presence.announce({ ...identity, capability })

      const error = yield* Effect.flip(presence.announce({ ...identity, capability, ...invalid }))

      expect(error.code).toBe("invalid_request")
      expect(yield* presence.list({ capability, branchId })).toEqual([announced])
    }).pipe(Effect.provide(shareLayer)))
}

const changes = [
  { field: "agentKind", first: { agentKind: "coding" }, second: { agentKind: "codex" } },
  { field: "via", first: { via: "ssh" }, second: { via: "cli" } },
  { field: "runId", first: { runId: "run-1" }, second: { runId: "run-2" } }
] as const

for (const { field, first, second } of changes) {
  it.effect(`emits a roster whose only change is ${field}`, () => {
    const before = new Participant({ ...identity, ...first, leaseExpiresAtMs: 1_000 })
    const after = new Participant({ ...identity, ...second, leaseExpiresAtMs: 1_000 })
    // A later lease ends the watch promptly if the metadata change is suppressed.
    const renewed = new Participant({ ...identity, ...second, leaseExpiresAtMs: 2_000 })
    const rosters = [[before], [after], [renewed]]
    let reads = 0
    const presenceLayer = Layer.succeed(
      BranchPresence.BranchPresence,
      BranchPresence.makeNoop({
        list: () => Effect.sync(() => rosters[Math.min(reads++, 2)]!),
        changes: Stream.make(branchId, branchId)
      })
    )
    const handlers = BranchServer.layerHandlers.pipe(
      Layer.provide(Layer.mergeAll(shareLayer, presenceLayer, BranchCommands.layerNoop, BranchIds.layer)),
      Layer.merge(Layer.succeed(SyncAuth, SyncAuth.of((effect) => effect)))
    )
    return Effect.gen(function*() {
      const client = yield* RpcTest.makeClient(BranchRpcs, { flatten: true })
      const frames = yield* client("Branch.WatchRoster", { capability, branchId }).pipe(
        Stream.take(2),
        Stream.runCollect
      )

      expect(Array.from(frames, (frame) => frame.participants)).toEqual([[before], [after]])
    }).pipe(Effect.provide(handlers))
  })
}
