import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import * as HostLiveness from "../src/HostLiveness.ts"

const identity = { hostId: "host", pid: 4242 }

const check = async (owner: HostLiveness.Owner, claimant: HostLiveness.Owner) => {
  const probed: Array<number> = []
  const isAlive = HostLiveness.isAlive({
    hostId: "host",
    signal: (pid) => {
      probed.push(pid)
    }
  })
  return { alive: await Effect.runPromise(isAlive(owner, { claimant })), probed }
}

describe("HostLiveness with the claimant's own pid", () => {
  it.each([
    { name: "the owner", owner: identity, claimant: { ...identity, nonce: "n" } },
    { name: "the claimant", owner: { ...identity, nonce: "n" }, claimant: identity },
    { name: "both sides", owner: identity, claimant: identity }
  ])("probes the pid when the nonce is missing from $name", async ({ claimant, owner }) => {
    expect(await check(owner, claimant)).toEqual({ alive: true, probed: [4242] })
  })

  it("reclaims an earlier nonce without probing", async () => {
    expect(await check({ ...identity, nonce: "old" }, { ...identity, nonce: "new" }))
      .toEqual({ alive: false, probed: [] })
  })
})
