/**
 * Trust-scoped generation quarantine of the local action cache (ADR-05, C02,
 * C05, P26): a quarantined key or generation is fenced on every read before
 * any tier is consulted, before its entry is cleaned up, and a delayed old
 * writer cannot republish it.
 */
import * as Fs from "node:fs/promises"
import { createServer, type IncomingMessage } from "node:http"
import * as Os from "node:os"
import * as NodePath from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { type CachedResult, type CacheStore, openCache } from "../src/Cache.ts"
import * as CacheQuarantine from "../src/CacheQuarantine.ts"
import { recordPutEntryStatus } from "../src/internal/RemoteCacheCircuit.ts"

const temporaryDirectories: Array<string> = []
afterAll(async () => {
  await Promise.all(temporaryDirectories.map((directory) => Fs.rm(directory, { recursive: true, force: true })))
})

const temporary = async (): Promise<string> => {
  const directory = await Fs.realpath(await Fs.mkdtemp(NodePath.join(Os.tmpdir(), "smthrs-quarantine-")))
  temporaryDirectories.push(directory)
  return directory
}

const key = "a".repeat(64)
const other = "b".repeat(64)
const result = (entryKey: string, output: unknown = { ok: true }): CachedResult => ({
  key: entryKey,
  target: "ShellTest",
  label: "//:test",
  exitOk: true,
  output,
  storedAt: "2026-12-31T00:00:00.000Z"
})

/** A real local store with every read it serves counted. */
const counted = async (root: string): Promise<{ readonly store: CacheStore; readonly reads: () => number }> => {
  const store = await openCache({ workspaceRoot: root, cacheDirectory: ".flows" })
  let reads = 0
  return {
    reads: () => reads,
    store: {
      ...store,
      get: (entryKey, options) => {
        reads += 1
        return store.get(entryKey, options)
      },
      put: (entryKey, entry, options) => store.put(entryKey, entry, options),
      close: () => store.close()
    }
  }
}

const scope = { partition: "tenant-a", generation: "g1" }

describe.each([
  ["memory", async () => CacheQuarantine.memoryLedger()],
  ["file", async () => CacheQuarantine.fileLedger(NodePath.join(await temporary(), "quarantine"))]
])("%s ledger", (_name, ledgerOf) => {
  it("fences reads of a quarantined key before any tier is read, and only in its partition", async () => {
    const root = await temporary()
    const ledger = await ledgerOf()
    const { store, reads } = await counted(root)
    const fenced = CacheQuarantine.fence(store, ledger, scope)
    const neighbour = CacheQuarantine.fence(store, ledger, { ...scope, partition: "tenant-b" })
    await fenced.put(key, result(key))
    expect(await fenced.get(key)).toMatchObject({ key, exitOk: true })
    expect(fenced.fenced(key)).toBe(false)
    expect(reads()).toBe(1)
    await ledger.quarantineKey(scope, key, "false hit caught by a cold check")
    expect(await fenced.get(key)).toBeNull()
    expect(fenced.fenced(key)).toBe(true)
    // The fenced read never reached the store behind the fence.
    expect(reads()).toBe(1)
    expect(await neighbour.get(key)).toMatchObject({ key })
    expect(neighbour.fenced(key)).toBe(false)
    expect(await fenced.get(other)).toBeNull()
    expect(fenced.fenced(other)).toBe(false)
    await fenced.close()
  })

  it("fences a whole generation of its partition, never another partition", async () => {
    const root = await temporary()
    const ledger = await ledgerOf()
    const { store } = await counted(root)
    await store.put(key, result(key))
    await store.put(other, result(other))
    await ledger.quarantineGeneration(scope, "poisoned generation")
    const old = CacheQuarantine.fence(store, ledger, scope)
    expect(await old.get(key)).toBeNull()
    expect(await old.get(other)).toBeNull()
    expect(await CacheQuarantine.fence(store, ledger, { ...scope, partition: "tenant-b" }).get(other)).toMatchObject({
      key: other
    })
    await store.close()
  })

  it("never re-exposes a fenced generation's entries when the generation is bumped", async () => {
    const root = await temporary()
    const ledger = await ledgerOf()
    const { store, reads } = await counted(root)
    const g1 = CacheQuarantine.fence(store, ledger, scope)
    await g1.put(key, result(key, { poisoned: true }))
    await g1.put(other, result(other, { poisoned: true }))
    // An entry published outside any fence has no known generation.
    const unknown = "c".repeat(64)
    await store.put(unknown, result(unknown))
    await ledger.quarantineGeneration(scope, "poisoned generation")
    const g2 = CacheQuarantine.fence(store, ledger, { ...scope, generation: "g2" })
    const before = reads()
    expect(await g2.get(key)).toBeNull()
    expect(await g2.get(other)).toBeNull()
    // Unknown provenance fails closed while any generation of the partition is fenced.
    expect(await g2.get(unknown)).toBeNull()
    expect([g2.fenced(key), g2.fenced(other), g2.fenced(unknown)]).toEqual([true, true, true])
    expect(reads()).toBe(before)
    // A fourth generation refuses them just the same.
    expect(await CacheQuarantine.fence(store, ledger, { ...scope, generation: "g4" }).get(key)).toBeNull()
    // An honest rebuild under g2 republishes the key, which g2 then reads.
    await g2.put(key, result(key, { rebuilt: true }))
    expect(await g2.get(key)).toMatchObject({ key, output: { rebuilt: true } })
    expect(await g2.get(other)).toBeNull()
    // The fenced generation still cannot read the rebuilt entry, nor publish.
    expect(await g1.get(key)).toBeNull()
    await expect(g1.put(other, result(other))).rejects.toBeInstanceOf(CacheQuarantine.PublicationFenced)
    // Only an explicit release lifts the generation tombstone.
    await ledger.releaseGeneration(scope)
    expect(await g2.get(other)).toMatchObject({ key: other, output: { poisoned: true } })
    expect(await g2.get(unknown)).toMatchObject({ key: unknown })
    expect(await g1.get(other)).toMatchObject({ key: other })
    await store.close()
  })

  it("keeps a quarantined key fenced across generations until it is released", async () => {
    const root = await temporary()
    const ledger = await ledgerOf()
    const { store } = await counted(root)
    await CacheQuarantine.fence(store, ledger, scope).put(key, result(key))
    await ledger.quarantineKey(scope, key, "false hit")
    const g2 = CacheQuarantine.fence(store, ledger, { ...scope, generation: "g2" })
    expect(await g2.get(key)).toBeNull()
    expect(await ledger.publicationFenced(scope, key)).toBe(true)
    expect(await ledger.publicationFenced({ ...scope, generation: "g2" }, key)).toBe(true)
    await expect(g2.put(key, result(key))).rejects.toMatchObject({
      _tag: "smithers-build/PublicationFenced",
      key,
      scope: { ...scope, generation: "g2" },
      message: `a quarantine fenced the publication of ${key} in tenant-a`
    })
    await ledger.releaseKey(scope, key)
    expect(await g2.get(key)).toMatchObject({ key })
    await g2.put(key, result(key, { rebuilt: true }))
    expect(await g2.get(key)).toMatchObject({ output: { rebuilt: true } })
    await store.close()
  })

  it("refuses an empty partition or generation", async () => {
    const ledger = await ledgerOf()
    const { store } = await counted(await temporary())
    expect(() => CacheQuarantine.fence(store, ledger, { partition: "", generation: "g" })).toThrow(
      "a quarantine scope names a partition and a generation"
    )
    await expect(ledger.quarantineKey({ partition: "p", generation: "" }, key, "x")).rejects.toThrow(TypeError)
    await expect(ledger.quarantineGeneration({ partition: "", generation: "g" }, "x")).rejects.toThrow(TypeError)
    await expect(ledger.published({ partition: "", generation: "g" }, key)).rejects.toThrow(TypeError)
    await expect(ledger.releaseKey({ partition: "p", generation: "" }, key)).rejects.toThrow(TypeError)
    await expect(ledger.releaseGeneration({ partition: "", generation: "g" })).rejects.toThrow(TypeError)
    await store.close()
  })
})

describe("CacheQuarantine.quarantine", () => {
  it("writes the tombstone before cleanup, and a delayed old writer cannot resurrect the key", async () => {
    const root = await temporary()
    const ledger = CacheQuarantine.fileLedger(NodePath.join(root, ".flows", "quarantine"))
    const { store, reads } = await counted(root)
    const fenced = CacheQuarantine.fence(store, ledger, scope)
    await fenced.put(key, result(key, { poisoned: true }))
    const cacheRoot = NodePath.join(root, ".flows", "cache")
    const observed: Array<string> = []
    const quarantined = await CacheQuarantine.quarantine({
      ledger,
      scope,
      key,
      reason: "false_hit_soundness_break",
      cleanup: async (suspect) => {
        // Cleanup runs only once every read through the fence already misses.
        observed.push(`fenced=${String(await ledger.fenced(scope, suspect))}`)
        observed.push(`read=${JSON.stringify(await fenced.get(suspect))}`)
        return CacheQuarantine.removeLocalEntry(cacheRoot)(suspect)
      }
    })
    expect(quarantined).toEqual({ fenced: true, deleted: true })
    expect(observed).toEqual(["fenced=true", "read=null"])
    const before = reads()
    // The old writer that ran against the poisoned state publishes late: it is refused, never reported stored.
    let published: boolean | undefined
    await expect(
      fenced.put(key, result(key, { poisoned: true }), {
        cobuild: { id: "c", owner: "o", isCurrent: () => true, onPublish: (value) => (published = value) }
      })
    ).rejects.toBeInstanceOf(CacheQuarantine.PublicationFenced)
    await expect(fenced.put(key, result(key, { poisoned: true }))).rejects.toSatisfy(
      CacheQuarantine.isPublicationFenced
    )
    expect(CacheQuarantine.isPublicationFenced(new Error("other"))).toBe(false)
    expect(published).toBe(false)
    expect(await fenced.get(key)).toBeNull()
    expect(reads()).toBe(before)
    // Nothing reached the store underneath: the entry stays removed.
    expect(await store.get(key)).toBeNull()
    expect(await CacheQuarantine.removeLocalEntry(cacheRoot)(key)).toBe(false)
    await fenced.close()
  })

  it("keeps the key quarantined when cleanup fails, and quarantines without cleanup", async () => {
    const ledger = CacheQuarantine.memoryLedger()
    await expect(
      CacheQuarantine.quarantine({
        ledger,
        scope,
        key,
        reason: "cas mismatch",
        cleanup: () => Promise.reject(new Error("the cache is down"))
      })
    ).rejects.toThrow("the cache is down")
    expect(await ledger.fenced(scope, key)).toBe(true)
    expect(await CacheQuarantine.quarantine({ ledger, scope, key: other, reason: "x" })).toEqual({
      fenced: true,
      deleted: false
    })
    expect(await ledger.fenced(scope, other)).toBe(true)
  })

  it("refuses the answer of a read that a quarantine overtook while it was in flight", async () => {
    const ledger = CacheQuarantine.memoryLedger()
    const racing: CacheStore = {
      get: async (entryKey) => {
        await ledger.quarantineKey(scope, entryKey, "landed mid-read")
        return result(entryKey)
      },
      put: async () => undefined,
      close: async () => undefined
    }
    const fenced = CacheQuarantine.fence(racing, ledger, scope)
    expect(await fenced.get(key)).toBeNull()
    expect(fenced.fenced(key)).toBe(true)
  })

  it("forwards cost and telemetry hooks of the fenced store", async () => {
    const recordExecutionCost = () => undefined
    const telemetry = () => ({}) as never
    const inner: CacheStore = {
      get: async () => null,
      put: async () => undefined,
      recordExecutionCost,
      telemetry,
      close: async () => undefined
    }
    const fenced = CacheQuarantine.fence(inner, CacheQuarantine.memoryLedger(), scope)
    expect(fenced.recordExecutionCost).toBe(recordExecutionCost)
    expect(fenced.telemetry).toBe(telemetry)
    const bare = CacheQuarantine.fence(
      { ...inner, recordExecutionCost: undefined, telemetry: undefined },
      CacheQuarantine.memoryLedger(),
      scope
    )
    expect(bare.recordExecutionCost).toBeUndefined()
    expect(bare.telemetry).toBeUndefined()
  })

  it("fails closed on a tombstone directory it cannot examine", async () => {
    const root = await temporary()
    const blocked = NodePath.join(root, "not-a-directory")
    await Fs.writeFile(blocked, "")
    // Every tombstone path under a regular file answers ENOTDIR: treated as present.
    expect(await CacheQuarantine.fileLedger(blocked).fenced(scope, key)).toBe(true)
    expect(await CacheQuarantine.fileLedger(blocked).publicationFenced(scope, key)).toBe(true)
  })

  it("fails closed on a directory it cannot list and treats an unreadable record as unknown provenance", async () => {
    const root = await temporary()
    const directory = NodePath.join(root, "quarantine")
    const ledger = CacheQuarantine.fileLedger(directory)
    // No directory holds no tombstone: an unknown publisher is readable.
    expect(await ledger.fenced(scope, key)).toBe(false)
    await ledger.published(scope, key)
    await ledger.quarantineGeneration({ ...scope, generation: "g0" }, "older")
    // The record names g1, which is not fenced.
    expect(await ledger.fenced(scope, key)).toBe(false)
    const record = (await Fs.readdir(directory)).find((name) => name.startsWith("published-"))!
    for (const text of ["not json", "{\"generation\":\"\"}", "{\"generation\":7}"]) {
      await Fs.writeFile(NodePath.join(directory, record), text)
      // Unknown provenance while g0 is fenced: refused.
      expect(await ledger.fenced(scope, key)).toBe(true)
    }
    await ledger.releaseGeneration({ ...scope, generation: "g0" })
    expect(await ledger.fenced(scope, key)).toBe(false)
    // A record that cannot be read as a file is unknown provenance too.
    await Fs.rm(NodePath.join(directory, record))
    await Fs.mkdir(NodePath.join(directory, record))
    expect(await ledger.fenced(scope, key)).toBe(false)
    await ledger.quarantineGeneration({ ...scope, generation: "g0" }, "older")
    expect(await ledger.fenced(scope, key)).toBe(true)
    // A tombstone directory that cannot be listed fails closed.
    const unlistable = NodePath.join(root, "unlistable")
    await Fs.mkdir(unlistable, { mode: 0o300 })
    try {
      expect(await CacheQuarantine.fileLedger(unlistable).fenced(scope, key)).toBe(process.getuid?.() !== 0)
    } finally {
      await Fs.chmod(unlistable, 0o700)
    }
  })

  it("fences through a ledger that only fences, refusing publications as it refuses reads", async () => {
    const complete = CacheQuarantine.memoryLedger()
    // A structural ledger of the three required members, as another package may pass.
    const minimal: CacheQuarantine.Ledger = {
      fenced: complete.fenced,
      quarantineKey: complete.quarantineKey,
      quarantineGeneration: complete.quarantineGeneration
    }
    const { store } = await counted(await temporary())
    const fenced = CacheQuarantine.fence(store, minimal, scope)
    await fenced.put(key, result(key))
    expect(await fenced.get(key)).toMatchObject({ key })
    await minimal.quarantineKey(scope, key, "x")
    await expect(fenced.put(key, result(key))).rejects.toBeInstanceOf(CacheQuarantine.PublicationFenced)
    expect(fenced.fenced(key)).toBe(true)
    await fenced.close()
  })

  it("removes only a present local entry and rethrows anything but absence", async () => {
    const root = await temporary()
    await expect(CacheQuarantine.removeLocalEntry(NodePath.join(root, "missing"))(key)).resolves.toBe(false)
    const shard = NodePath.join(root, key.slice(0, 2), `${key}.json`)
    await Fs.mkdir(shard, { recursive: true })
    await expect(CacheQuarantine.removeLocalEntry(root)(key)).rejects.toMatchObject({})
  })
})

describe("CacheQuarantine.remoteDelete", () => {
  const serve = async (
    respond: (request: IncomingMessage) => { readonly status: number; readonly body: string }
  ): Promise<
    { readonly endpoint: string; readonly seen: Array<IncomingMessage>; readonly close: () => Promise<void> }
  > => {
    const seen: Array<IncomingMessage> = []
    const server = createServer((request, response) => {
      seen.push(request)
      const answer = respond(request)
      response.writeHead(answer.status, { "content-type": "application/json" }).end(answer.body)
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const address = server.address() as { readonly port: number }
    return {
      endpoint: `http://127.0.0.1:${address.port}/`,
      seen,
      close: () => new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  it("sends the fenced quarantine delete with the write credential and reads the outcome", async () => {
    const server = await serve(() => ({ status: 200, body: "{\"quarantined\":true,\"deleted\":true}" }))
    try {
      const cleanup = CacheQuarantine.remoteDelete({
        endpoint: server.endpoint,
        writeToken: () => "write-token",
        recorded: { runId: "run-poison", eventSeq: 7 }
      })
      expect(await cleanup("ns/key")).toBe(true)
      const [request] = server.seen
      expect(request!.method).toBe("DELETE")
      expect(request!.url).toBe("/ac/ns%2Fkey?recordedRunId=run-poison&recordedEventSeq=7&quarantine=1")
      expect(request!.headers.authorization).toBe("Bearer write-token")
    } finally {
      await server.close()
    }
  })

  it("sends a bare quarantine without a credential when none is held, and refuses any other status", async () => {
    const answers = [
      { status: 200, body: "{\"quarantined\":true,\"deleted\":false}" },
      { status: 501, body: "{\"code\":\"QUARANTINE_UNSUPPORTED\"}" }
    ]
    const server = await serve(() => answers.shift()!)
    try {
      const signal = new AbortController().signal
      const cleanup = CacheQuarantine.remoteDelete({ endpoint: server.endpoint, writeToken: () => undefined, signal })
      expect(await cleanup(key)).toBe(false)
      expect(server.seen[0]!.url).toBe(`/ac/${key}?quarantine=1`)
      expect(server.seen[0]!.headers.authorization).toBeUndefined()
      const refused = cleanup(key)
      await expect(refused).rejects.toThrow(`the cache refused the quarantine of ${key}: HTTP 501`)
      await expect(refused).rejects.toMatchObject({ _tag: "smithers-build/QuarantineRefused", key, status: 501 })
    } finally {
      await server.close()
    }
  })

  it("keeps a remote store healthy when the service refuses a quarantined publication", () => {
    expect(recordPutEntryStatus(410, false)).toBe("quarantined")
    expect(recordPutEntryStatus(410, true)).toBe("quarantined")
  })
})
