/**
 * What a local node keeps in its SQLite file, and how it answers when it or its hub fails: real nodes over HTTP on
 * loopback, with files and hubs of their own.
 */
import { Principal } from "@smthrs/app-core"
import { ShardProtocol, ShardServer } from "@smthrs/sync"
import { Effect, Schema } from "effect"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { format } from "node:util"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { httpTransport, startNode } from "../src/commands/NodeServe.ts"

const shard = Schema.decodeUnknownSync(ShardProtocol.ShardId)("repo:example/project")
const token = "test-only-node-token-never-deployed"
const verify = Principal.sessions({
  [token]: {
    kind: "mcp",
    subject: "node",
    session: "node",
    capabilities: ["shard:append", `shard:read:${shard}`, `shard:sync:${shard}`, `shard:replicate:${shard}`]
  }
})
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" }

let dir = ""
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "node-store-"))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

type Node = Awaited<ReturnType<typeof startNode>>
/** Command ids that count up, whichever node asks. */
const counting = (from = 0) => {
  let next = from
  return Effect.sync(() => `command-${next++}`)
}
const append = async (node: Node, value: unknown) =>
  (await fetch(new URL("/mcp", node.origin), {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "shard__append", arguments: { value } }
    })
  })).json()
const pull = async (node: Node) => {
  const query = ShardProtocol.pullQuery({ version: 2, shard, epoch: 0, after: 0, limit: 500 })
  return (await fetch(new URL(`/api/shard/pull?${query}`, node.origin), { headers })).json()
}
const read = <A>(file: string, body: (db: DatabaseSync) => A): A => {
  const db = new DatabaseSync(file)
  try {
    return body(db)
  } finally {
    db.close()
  }
}
const stateOf = (file: string) =>
  read(file, (db) => (db.prepare("SELECT state FROM node_shard").get() as { state: string }).state)

/** Folds a node's tables into the one document a CLI before them kept, and drops them. */
const asBefore = (file: string) =>
  read(file, (db) => {
    const rows = (sql: string) => db.prepare(sql).all() as Array<Record<string, string>>
    const old = {
      ...JSON.parse(rows("SELECT state FROM node_shard")[0]!["state"]!),
      entries: rows("SELECT entry FROM node_entry ORDER BY seq").map((row) => JSON.parse(row["entry"]!)),
      receipts: Object.fromEntries(
        rows("SELECT key, receipt FROM node_receipt").map((row) => [row["key"], JSON.parse(row["receipt"]!)])
      ),
      authorityRuns: Object.fromEntries(
        rows("SELECT key, run FROM node_authority_run ORDER BY id").map((row) => [row["key"], JSON.parse(row["run"]!)])
      )
    }
    db.prepare("UPDATE node_shard SET state = ?").run(JSON.stringify(old))
    db.exec("DROP TABLE node_entry; DROP TABLE node_receipt; DROP TABLE node_authority_run")
  })

describe("a node's file", () => {
  it("does not write its whole history again for each command", async () => {
    const file = join(dir, "node.sqlite")
    const node = await startNode({ file, shard, node: "node", token, verify, commandId: counting() })
    for (let n = 0; n < 40; n++) expect(await append(node, "x".repeat(500))).not.toHaveProperty("error")
    expect((await pull(node)).entries).toHaveLength(40)
    await node.close()
    expect(stateOf(file).length).toBeLessThan(1000)
  })

  it("written by an earlier version keeps its history, its acknowledgments and its place", async () => {
    const file = join(dir, "node.sqlite")
    const options = { file, shard, node: "node", token, verify }
    let node = await startNode({ ...options, commandId: counting() })
    const first = await append(node, "first")
    const second = await append(node, "second")
    const before = await pull(node)
    await node.close()
    asBefore(file)
    const old = stateOf(file)
    expect(old).toContain("first")

    // Another node's or shard's options refuse the file and change nothing in it.
    await expect(startNode({ ...options, node: "other" })).rejects.toMatchObject({ code: "node_sqlite_mismatch" })
    expect(stateOf(file)).toBe(old)

    for (let opened = 0; opened < 2; opened++) {
      node = await startNode({ ...options, commandId: counting() })
      expect(await pull(node)).toEqual(before)
      // The same commands again: answered as they were the first time, and nothing is committed twice.
      expect(await append(node, "first")).toEqual(first)
      expect(await append(node, "second")).toEqual(second)
      expect(await node.sync()).toEqual({ position: { shard, epoch: 0, seq: 2 }, terminalFailures: [] })
      await node.close()
      expect(stateOf(file)).not.toContain("first")
    }
    node = await startNode({ ...options, commandId: counting(2) })
    expect(await append(node, "third")).toMatchObject({
      result: { structuredContent: { journalSeq: 3, position: { seq: 3 } } }
    })
    await node.close()
  })

  it("of a replica keeps what its hub delivered, through a restart", async () => {
    const hub = {
      ...ShardServer.make({ shard, store: ShardServer.memoryStore() }),
      origin: "https://hub.example"
    }
    const file = join(dir, "replica.sqlite")
    const options = { file, shard, node: "node", token, verify, hub }
    let node = await startNode({ ...options, commandId: counting() })
    for (const value of ["a", "b", "c"]) await append(node, value)
    expect(await node.sync()).toMatchObject({ position: { seq: 3 } })
    const before = await pull(node)
    expect(before.entries).toHaveLength(3)
    await node.close()
    node = await startNode({ ...options, commandId: counting(3) })
    expect(await pull(node)).toEqual(before)
    await append(node, "d")
    expect(await node.sync()).toMatchObject({ position: { seq: 4 } })
    expect((await pull(node)).entries).toHaveLength(4)
    await node.close()
  })
})

describe("a node that can't answer", () => {
  const logged = () => {
    const out = vi.spyOn(console, "log").mockImplementation(() => {})
    const err = vi.spyOn(console, "error").mockImplementation(() => {})
    return { out, err: () => err.mock.calls.map((call) => format(...call)).join("\n") }
  }
  const sync = async (node: Node) => {
    const response = await fetch(new URL("/api/shard/sync", node.origin), { method: "POST", headers })
    return { status: response.status, body: await response.json() }
  }

  it("says its hub is the one that failed, and logs it off the protocol's stdout", async () => {
    const { err, out } = logged()
    let status = 503
    const server = createServer((_request, response) => void response.writeHead(status).end("private hub detail"))
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const node = await startNode({
      file: ":memory:",
      shard,
      node: "node",
      token,
      verify,
      hub: httpTransport(origin, "hub-token")
    })
    try {
      for (status of [503, 403]) {
        expect(await sync(node)).toEqual({
          status: 502,
          body: { error: "hub_unavailable", message: `Hub refused shard request (HTTP ${status})` }
        })
      }
      await new Promise((resolve) => server.close(resolve))
      expect(await sync(node)).toEqual({
        status: 502,
        body: { error: "hub_unavailable", message: "Hub shard request failed" }
      })
      expect(err()).toContain("hub_unavailable")
      expect(err()).toContain("/api/shard/sync")
      expect(err()).not.toContain("private hub detail")
      expect(out).not.toHaveBeenCalled()
      // A hub that is down stops nothing else.
      expect((await pull(node)).entries).toEqual([])
    } finally {
      await node.close()
    }
  })

  it("answers 500 for a fault of its own, without its words, and 400 for a request it can't read", async () => {
    const { err } = logged()
    const node = await startNode({
      file: ":memory:",
      shard,
      node: "node",
      token,
      verify,
      hub: {
        origin: "https://hub.example",
        submit: () => Effect.die(new TypeError("private fault detail")),
        pull: () => Effect.die(new TypeError("private fault detail")),
        snapshot: () => Effect.die(new TypeError("private fault detail"))
      }
    })
    try {
      expect(await sync(node)).toEqual({ status: 500, body: { error: "internal" } })
      expect(err()).toContain("TypeError")
      expect(err()).not.toContain("private fault detail")
    } finally {
      await node.close()
    }
    const authority = await startNode({ file: ":memory:", shard, node: "node", token, verify })
    try {
      const statusOf = async (path: string, body?: string) =>
        (await fetch(new URL(path, authority.origin), {
          headers,
          ...(body === undefined ? {} : { method: "POST", body })
        })).status
      expect(await statusOf("/api/shard/submit", "{not json")).toBe(400)
      expect(await statusOf("/api/shard/submit", "{}")).toBe(400)
      expect(await statusOf(`/api/shard/pull?${new URLSearchParams({ shard, after: "x" })}`)).toBe(400)
    } finally {
      await authority.close()
    }
  })
})
