import { repositoryAdmission } from "../worker/RepositoryAdmission.ts"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import type { TerminalServerMessage, User } from "../src/protocol/Schemas.ts"
import { HubCore, makeMemoryHubStore } from "../worker/HubCore.ts"
import { SandboxSessionCoordinator } from "../worker/SandboxObject.ts"

const maintainer: User = { id: "gh:1", login: "will", avatarUrl: "", role: "maintainer" }
const viewerUser: User = { id: "gh:2", login: "bob", avatarUrl: "", role: "user" }

const makeSocket = () => {
  const sent: Array<TerminalServerMessage> = []
  return {
    sent,
    socket: {
      send: (raw: string) => sent.push(JSON.parse(raw) as TerminalServerMessage),
      close: () => { },
    },
  }
}

describe("Multiplayer Single-Driver Lease & Terminal Coordinator", () => {
  it("allows one driver and read-only viewers, enforces write lock, and supports release/handoff", async () => {
    const hub = new HubCore({ admission: repositoryAdmission("smithersai/smithers"), store: makeMemoryHubStore() })
    const mainSb = await Effect.runPromise(
      hub.openSandbox(maintainer, { kind: "repo", org: "smithersai", repo: "smithers" }),
    )

    const ptyWrites: Array<string> = []
    const coord = new SandboxSessionCoordinator({
      write: (data) => {
        ptyWrites.push(data)
        coord.broadcastOutput(data)
      },
      resize: () => { },
      replay: () => ({ data: "$ ", cols: 120, rows: 36 }),
    })

    const mSock = makeSocket()
    const vSock = makeSocket()

    // Maintainer joins main -> automatically acquires driver lease
    coord.attach(
      "c1",
      { socket: mSock.socket, user: maintainer, principal: { type: "human", id: maintainer.id, label: maintainer.login } },
      mainSb,
    )
    expect(coord.lease.driver?.id).toBe(maintainer.id)
    expect(mSock.sent[0]?.type).toBe("replay")

    // Non-maintainer joins main -> read-only viewer
    coord.attach(
      "c2",
      { socket: vSock.socket, user: viewerUser, principal: { type: "human", id: viewerUser.id, label: viewerUser.login } },
      mainSb,
    )
    expect(coord.lease.driver?.id).toBe(maintainer.id)
    expect(coord.lease.viewers.map((v) => v.id)).toEqual([viewerUser.id])

    // Viewer cannot send input or claim driver on main
    coord.handleClientMessage("c2", { type: "input", data: "rm -rf /\n" })
    expect(ptyWrites).toEqual([])
    expect(vSock.sent.at(-1)).toMatchObject({ type: "error", code: "not_driver" })

    coord.handleClientMessage("c2", { type: "claim_driver" })
    expect(coord.lease.driver?.id).toBe(maintainer.id)
    expect(vSock.sent.at(-1)).toMatchObject({ type: "error", code: "read_only" })

    // Driver input writes to PTY and fans out live to both driver and viewer
    coord.handleClientMessage("c1", { type: "input", data: "ls\r" })
    expect(ptyWrites).toEqual(["ls\r"])
    expect(vSock.sent.at(-1)).toEqual({ type: "output", data: "ls\r" })

    // Driver releases -> no driver until claimed
    coord.handleClientMessage("c1", { type: "release_driver" })
    expect(coord.lease.driver).toBeNull()

    // Agent principal (future agent-driven mode) can also attach and hold the driver lease
    const agentSock = makeSocket()
    coord.attach(
      "c3",
      {
        socket: agentSock.socket,
        user: maintainer,
        principal: { type: "agent", id: "agent:claude", label: "claude-code" },
      },
      mainSb,
    )
    expect(coord.lease.driver).toEqual({
      type: "agent",
      id: "agent:claude",
      label: "claude-code",
    })
  })
})

it("retains the driver while another socket for the same principal remains", async () => {
  const hub = new HubCore({ admission: repositoryAdmission("smithersai/smithers"), store: makeMemoryHubStore() })
  const sandbox = await Effect.runPromise(hub.openSandbox(maintainer, { kind: "repo", org: "smithersai", repo: "smithers" }))
  const writes: string[] = []
  const coordinator = new SandboxSessionCoordinator({ write: data => { writes.push(data) }, resize: () => { }, replay: () => ({ data: "", cols: 120, rows: 36 }) })
  const client = { socket: makeSocket().socket, user: maintainer, principal: { type: "human" as const, id: maintainer.id, label: maintainer.login } }
  coordinator.attach("old", client, sandbox, 1)
  coordinator.attach("new", client, sandbox, 2)
  coordinator.detach("old")
  expect(coordinator.lease.driver?.id).toBe(maintainer.id)
  expect(coordinator.lease.acquiredAt).toBe(1)
  coordinator.handleClientMessage("new", { type: "input", data: "still driving" })
  expect(writes).toEqual(["still driving"])
  coordinator.detach("new")
  expect(coordinator.lease.driver).toBeNull()
})
