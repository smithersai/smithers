/**
 * The shard sequencer and its client against their Lean 4 model
 * (`lean/smithers-state/SmithersState/ShardServer.lean`), over seeded traces.
 *
 * Every trace drives one `ShardServer` on `memoryStore` and three `ShardClient`s through new, repeated and altered
 * commands, commands under another epoch, a `decide` that throws, compactions in and out of range, epoch advances,
 * single pulls from arbitrary cursors and clients catching up. The reducer refuses a command while the shard holds
 * fewer events than it needs, so a refusal depends on when it was decided and a repeated one shows whether the first
 * answer stands.
 *
 * The same traces, run through the compiled Lean oracle, produced `fixtures/lean-shard-receipt.jsonl`. The receipt
 * carries a digest of the Lean sources, so it fails here when the model changes without it. After a change to the
 * sequencer, the model or the generator, write it again with the pinned Lean on the path:
 *   node lean/smithers-state/check.mjs --write
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type * as Schema from "effect/Schema"
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { ShardClient, type ShardProtocol, ShardServer } from "../src/index.ts"

const TRACES = 300
const STEPS = 48
/** Clients, by the most entries each asks for at a time. */
const LIMITS = [1, 2, 100] as const
const FIXTURE = fileURLToPath(new URL("fixtures/lean-shard-receipt.jsonl", import.meta.url))
const LEAN = new URL("../../../../../lean/smithers-state/", import.meta.url)

const shard = "repo:acme/widgets" as ShardProtocol.ShardId
const STREAMS = ["repo:acme/widgets" as ShardProtocol.StreamId, "repo:acme/gears" as ShardProtocol.StreamId] as const

interface Payload {
  readonly needs: number
  readonly events: ReadonlyArray<string>
  readonly throws: boolean
}

interface Submit {
  readonly op: "submit"
  readonly epoch: number
  readonly key: readonly [string, string]
  readonly stream: ShardProtocol.StreamId
  readonly payload: Payload
}

type Op =
  | Submit
  | { readonly op: "pull"; readonly epoch: number; readonly after: number; readonly limit: number }
  | { readonly op: "compact"; readonly seq: number }
  | { readonly op: "advanceEpoch" }
  | { readonly op: "sync"; readonly client: number; readonly limit: number }

const stats = {
  accepted: 0,
  acceptedWithoutEvents: 0,
  duplicates: 0,
  refused: 0,
  /** A refused command sent again when the reducer would by then accept it. */
  refusalsThatStood: 0,
  conflictsWithPosition: 0,
  conflictsWithoutPosition: 0,
  staleEpochs: 0,
  aborted: 0,
  compactions: 0,
  compactionsOutOfRange: 0,
  epochAdvances: 0,
  pages: 0,
  resyncs: 0,
  /** A client that took a snapshot of the epoch it was already on. */
  sameEpochSnapshots: 0
}

const encoder = new TextEncoder()
const FNV_INIT = 2166136261
const fnv = (seed: number, text: string): number => {
  let h = seed
  for (const byte of encoder.encode(text)) h = Math.imul(h ^ byte, 16777619)
  return h >>> 0
}

/** Keys here are ASCII, so sorting them and `JSON.stringify` is RFC 8785. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item)

const mulberry32 = (seed: number) => {
  let a = seed >>> 0
  return (): number => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const eventsOf = (entries: ReadonlyArray<ShardProtocol.Entry>): ReadonlyArray<string> =>
  entries.flatMap((entry) => entry.events.map((event) => `${entry.seq}:${String(event)}`))

const simulate = (seed: number) =>
  Effect.gen(function*() {
    const rng = mulberry32(seed)
    const int = (n: number): number => Math.floor(rng() * n)
    const pick = <A>(items: ReadonlyArray<A>): A => items[int(items.length)]!

    const store = ShardServer.memoryStore()
    /** The fold of the snapshot and every entry after it, through `seq`. */
    const stateThrough = (seq: number): ReadonlyArray<string> => {
      const { floor, snapshot } = store.head()
      const kept = store.read(floor, Number.MAX_SAFE_INTEGER).filter((entry) => entry.seq <= seq)
      return [...(snapshot ?? []) as ReadonlyArray<string>, ...eventsOf(kept)]
    }
    const state = () => stateThrough(Number.MAX_SAFE_INTEGER)
    const server = ShardServer.make({
      shard,
      store,
      decide: (command) => {
        const payload = command.payload as unknown as Payload
        if (payload.throws) throw new Error("decide failed")
        return state().length < payload.needs
          ? { _tag: "Refused", reason: `needs ${payload.needs}` }
          : { _tag: "Accepted", events: payload.events }
      }
    })

    const clients = yield* Effect.forEach(LIMITS, (limit, index) =>
      Effect.gen(function*() {
        const view = { state: [] as ReadonlyArray<string>, epoch: 0 }
        const client = yield* ShardClient.make({
          shard,
          node: `client-${index}`,
          transport: server,
          store: ShardClient.memoryStore(),
          limit,
          apply: (delivery) =>
            Effect.sync(() => {
              if (delivery._tag === "Entries") {
                view.state = [...view.state, ...eventsOf(delivery.entries)]
                return
              }
              if (delivery.snapshot.position.epoch === view.epoch) stats.sameEpochSnapshots++
              view.epoch = delivery.snapshot.position.epoch
              view.state = (delivery.snapshot.state ?? []) as ReadonlyArray<string>
            })
        })
        return { client, view }
      }))

    const hub = () => {
      const { epoch, floor, head, snapshot } = store.head()
      const entries = store.read(floor, Number.MAX_SAFE_INTEGER)
        .map(({ epoch, events, key, seq }) => ({ epoch, events, key, seq }))
      return { epoch, head, floor, snapshot: snapshot ?? [], entries }
    }

    const run = (op: Op): Effect.Effect<readonly [code: string, touched: unknown]> =>
      Effect.gen(function*() {
        switch (op.op) {
          case "submit": {
            const command = { key: op.key, stream: op.stream, payload: op.payload as unknown as Schema.Json }
            const reply = yield* Effect.exit(server.submit({ version: 2, shard, epoch: op.epoch, command }))
            const held = store.receipt(op.key)
            const receipt = held === undefined
              ? null
              : { epoch: held.seq === null ? null : held.epoch, seq: held.seq, reason: held.reason }
            const touched = { ...hub(), receipt }
            if (Exit.isFailure(reply)) return ["X", touched] as const
            const answer = reply.value
            switch (answer._tag) {
              case "Accepted":
                return [`A:${answer.position.epoch}:${answer.position.seq}`, touched] as const
              case "Duplicate":
                return [`D:${answer.position.epoch}:${answer.position.seq}`, touched] as const
              case "Refused":
                return [`R:${answer.reason}`, touched] as const
              case "IdempotencyConflict":
                return [
                  answer.position === null ? "C" : `C:${answer.position.epoch}:${answer.position.seq}`,
                  touched
                ] as const
              case "StaleEpoch":
                return [`E:${answer.epoch}`, touched] as const
            }
          }
          case "pull": {
            const { after, epoch, limit } = op
            const reply = yield* Effect.orDie(server.pull({ version: 2, shard, epoch, after, limit }))
            return reply._tag === "Resync"
              ? [`Y:${reply.epoch}:${reply.snapshotSeq}`, null] as const
              : [
                `P:${reply.through}:${reply.done}`,
                reply.entries.map(({ epoch, events, key, seq }) => ({ epoch, events, key, seq }))
              ] as const
          }
          case "compact": {
            const done = yield* Effect.exit(server.compact(op.seq, stateThrough(op.seq)))
            return [Exit.isSuccess(done) ? `K:${op.seq}` : "O", hub()] as const
          }
          case "advanceEpoch":
            return [`B:${(yield* server.advanceEpoch).epoch}`, hub()] as const
          case "sync": {
            const { client, view } = clients[op.client]!
            const { epoch, seq } = yield* Effect.orDie(client.pull)
            return [`S:${epoch}:${seq}`, { epoch, applied: seq, state: view.state }] as const
          }
        }
      })

    const ops: Array<Op> = []
    const results: Array<string> = []
    const sent: Array<Submit> = []
    const refused = new Set<string>()
    let digest = FNV_INIT
    let commands = 0

    const exec = (op: Op) =>
      Effect.gen(function*() {
        const held = state().length
        const [code, touched] = yield* run(op)
        ops.push(op)
        results.push(code)
        digest = fnv(fnv(digest, code), canonical(touched))
        const kind = code[0]
        if (op.op === "submit") {
          const key = JSON.stringify(op.key)
          if (kind === "A") {
            stats.accepted++
            if (op.payload.events.length === 0) stats.acceptedWithoutEvents++
          } else if (kind === "D") stats.duplicates++
          else if (kind === "R") {
            stats.refused++
            if (refused.has(key) && held >= op.payload.needs) stats.refusalsThatStood++
            refused.add(key)
          } else if (code === "C") stats.conflictsWithoutPosition++
          else if (kind === "C") stats.conflictsWithPosition++
          else if (kind === "E") stats.staleEpochs++
          else stats.aborted++
        } else if (kind === "K") stats.compactions++
        else if (kind === "O") stats.compactionsOutOfRange++
        else if (kind === "B") stats.epochAdvances++
        else if (kind === "P") stats.pages++
        else if (kind === "Y") stats.resyncs++
      })

    /** The current epoch, or, now and then, the one before or after it. */
    const epoch = (): number => {
      const current = store.head().epoch
      return rng() < 0.85 ? current : Math.max(0, current + pick([-1, 1]))
    }

    for (let step = 0; step < STEPS; step++) {
      const roll = rng()
      const { floor, head } = store.head()
      if (roll < 0.36) {
        const op: Submit = {
          op: "submit",
          epoch: epoch(),
          key: [pick(["alice", "bob"]), `${commands++}`],
          stream: pick(STREAMS),
          payload: {
            needs: rng() < 0.35 ? state().length + int(3) : 0,
            events: Array.from({ length: int(4) }, () => pick(["made", "moved", "tab\there", "é 😀"])),
            throws: rng() < 0.06
          }
        }
        sent.push(op)
        yield* exec(op)
      } else if (roll < 0.62 && sent.length > 0) {
        const op = pick(sent)
        const change = rng()
        yield* exec({
          ...op,
          epoch: epoch(),
          ...(change < 0.12
            ? { payload: { ...op.payload, events: [...op.payload.events, "more"] } }
            : change < 0.2
            ? { stream: op.stream === STREAMS[0] ? STREAMS[1] : STREAMS[0] }
            : {})
        })
      } else if (roll < 0.72) yield* exec({ op: "pull", epoch: epoch(), after: int(head + 2), limit: 1 + int(4) })
      else if (roll < 0.79) yield* exec({ op: "compact", seq: Math.max(0, floor - 1 + int(head - floor + 3)) })
      else if (roll < 0.83) yield* exec({ op: "advanceEpoch" })
      else {
        const client = int(LIMITS.length)
        yield* exec({ op: "sync", client, limit: LIMITS[client]! })
      }
    }
    // Everyone catches up, and holds the shard's own state.
    for (const [client, limit] of LIMITS.entries()) {
      yield* exec({ op: "sync", client, limit })
      expect(clients[client]!.view.state, `seed ${seed}: client ${client} did not converge`).toEqual(state())
    }

    const line = JSON.stringify({ seed, detail: seed % 50 === 0, clients: LIMITS.length, ops })
    return { seed, line, results, digest }
  })

/** Bounded: a sequencer that never lets a client catch up must fail here, not hang. */
const simulateAll = () =>
  Effect.runPromise(
    Effect.forEach(Array.from({ length: TRACES }, (_, index) => index + 1), simulate).pipe(Effect.timeout("1 minute"))
  )

const traces = await simulateAll()
const seen = { ...stats }

const writeTo = process.env["LEAN_WRITE_TRACES"]
if (writeTo !== undefined && writeTo !== "") {
  writeFileSync(writeTo, traces.map((trace) => `${trace.line}\n`).join(""))
}

describe("ShardServer against its Lean model", () => {
  it("reaches every kind of answer", () => {
    for (const [kind, count] of Object.entries(seen)) {
      expect(count, `no trace reached ${kind}`).toBeGreaterThan(0)
    }
  })

  it("is deterministic: the same seeds yield the same traces", async () => {
    expect(await simulateAll()).toEqual(traces)
  })

  it("agrees with the Lean oracle on every reply and every state", async () => {
    const { modelDigest } = await import(new URL("digest.mjs", LEAN).href) as {
      readonly modelDigest: (main: string) => string
    }
    const lines = readFileSync(FIXTURE, "utf8").trimEnd().split("\n").map((line) =>
      JSON.parse(line) as Record<string, unknown>
    )
    const trailer = lines.pop()!
    expect(trailer["traces"]).toBe(TRACES)
    expect(
      trailer["modelSha256"],
      "the Lean model changed after this receipt: run node lean/smithers-state/check.mjs --write"
    ).toBe(modelDigest("ShardMain.lean"))
    expect(lines).toHaveLength(TRACES)
    lines.forEach((lean, index) => {
      const trace = traces[index]!
      const label = `seed ${trace.seed}`
      expect(lean["inputFnv"], `${label}: the receipt came from another trace; write it again`).toBe(
        fnv(FNV_INIT, `${trace.line}\n`)
      )
      if (lean["results"] !== undefined) expect(lean["results"], label).toEqual(trace.results)
      expect(lean["ops"], label).toBe(trace.results.length)
      expect(lean["digest"], `${label}: Lean and TypeScript disagree on a reply or a state`).toBe(trace.digest)
    })
  })
})
