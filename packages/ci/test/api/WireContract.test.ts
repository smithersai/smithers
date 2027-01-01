/**
 * P32 and P34: one wire contract for every client. The schema has 20 methods, 22 events and 10 resources; the
 * shared decoder rejects every known schema-valid lie on ingress and on output; and the command core gives one
 * accepted effect per `(principal, line, key)`, `409` on a changed body, `412` on a stale revision, `410` on an
 * expired cursor and `operation({ key })` recovery of an unknown outcome.
 */
import { describe, expect, it } from "vitest"
import {
  body,
  D,
  ERROR_CODES,
  EVENT_TYPES,
  FIXED_RESOURCES,
  input,
  isMethod,
  method,
  METHODS,
  output,
  RESOURCE_TEMPLATES,
  SCOPES,
  WRITE_METHODS
} from "../../src/api/Schema.ts"
import { decodeBody, decodeInput, decodeOutput, validate } from "../../src/api/SemanticDecode.ts"
import type { Operation } from "../../src/api/Wire.ts"
import { canonicalDigest } from "../../src/chain/index.ts"
import {
  execute,
  failure,
  IDEMPOTENCY_TTL_MS,
  type LineStore,
  type Principal,
  project,
  settleOperation
} from "../../src/factory/Commands.ts"
import { prune, RETENTION_MS } from "../../src/factory/Events.ts"
import { oidOf } from "../factory/fixtures.ts"
import {
  coldProof,
  groupOf,
  NOW,
  proof,
  queue,
  repair,
  signals,
  silence,
  status,
  store,
  tipRevision,
  unrunDecision,
  unrunRevision,
  view
} from "./fixtures.ts"

const owner: Principal = { id: "will", scopes: ["read", "attach", "run", "queue", "manage", "repair"] }
const reader: Principal = { id: "agent", scopes: ["read"] }
/** The operation id prefix of the fixture line: `op_` and the first 8 hex digits of its digest. */
const OP = `op_${canonicalDigest(["operation", status.repo, status.line]).slice(0, 8)}`

const ok = <A>(result: { readonly outcome: { readonly ok: boolean } } & { readonly outcome: unknown }): A => {
  const outcome = result.outcome as { ok: true; value: A } | { ok: false; error: unknown }
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.error))
  return outcome.value
}

describe("P32 one schema", () => {
  it("has 20 methods, 22 event types, 10 resources and six grants", () => {
    expect(METHODS).toHaveLength(20)
    expect(EVENT_TYPES).toHaveLength(22)
    expect(FIXED_RESOURCES.length + RESOURCE_TEMPLATES.length).toBe(10)
    expect(SCOPES).toEqual(["read", "attach", "run", "queue", "manage", "repair"])
    expect(METHODS.filter((name) => method(name).scope === "read")).toHaveLength(10)
    expect(WRITE_METHODS).toHaveLength(10)
    expect(["sync", "verify"].map((name) => method(name as "sync").scope)).toEqual(["run", "run"])
    expect(["configure", "hint", "unsilenceCache", "detach"].every((name) => method(name as "hint").scope === "manage"))
      .toBe(true)
    expect(isMethod("status")).toBe(true)
    expect(isMethod("toString")).toBe(false)
    expect(ERROR_CODES).toHaveLength(14)
  })

  it("unwraps every root to a literal object and carries only the definitions it references", () => {
    for (const name of METHODS) {
      expect(input(name)["type"]).toBe("object")
      expect(output(name)["type"]).toBe("object")
      const text = JSON.stringify([input(name), output(name)])
      for (const reference of text.matchAll(/#\/\$defs\/(\w+)/g)) {
        const defs = { ...(input(name)["$defs"] ?? {}), ...(output(name)["$defs"] ?? {}) } as Record<string, unknown>
        expect(Object.keys(defs)).toContain(reference[1])
      }
    }
    expect(input("status")["$defs"]).toBeUndefined()
    expect(body("Event")["$defs"]).toHaveProperty("Proof")
    expect(Object.keys(D)).toContain("CacheSilence")
  })

  it("accepts the whole consistent read model", () => {
    for (
      const [name, value] of [
        ["Status", { ...status, scopes: ["read"], rev: 7, seq: 3 }],
        ["Revision", tipRevision],
        ["Revision", unrunRevision],
        ["Repair", repair],
        ["Proof", proof],
        ["Proof", coldProof],
        ...queue.map((item) => ["Item", item] as const),
        ...signals.map((signal) => ["CacheSignal", signal] as const),
        ["CacheSilence", silence("sil-019")]
      ] as const
    ) {
      expect(validate({ $ref: `#/$defs/${name}` }, value)).toEqual([])
    }
  })
})

describe("P32 schema-valid lies are rejected on ingress and on output", () => {
  const lies: ReadonlyArray<readonly [string, string, unknown]> = [
    ["cold proof with reuse", "Proof", { ...coldProof, counts: { ...coldProof.counts, passedFresh: 19, reused: 1 } }],
    ["cold proof with a failure", "Proof", {
      ...coldProof,
      counts: { ...coldProof.counts, passedFresh: 19, failed: 1 }
    }],
    ["counts that do not add up", "Proof", { ...proof, counts: { ...proof.counts, passedFresh: 17 } }],
    ["unrun without a group", "Decision", { ...unrunDecision(2), group: null }],
    ["unrun with a held review", "Decision", { ...unrunDecision(2), group: { ...groupOf(1), review: "hold" } }],
    ["a group wider than the queue", "ApprovedGroup", { ...groupOf(1), depth: 3 }],
    ["an integrated item not ending at its tip", "Item", { ...queue[0]!, commits: [...queue[0]!.commits].reverse() }],
    ["an integrated item with no commits", "Item", { ...queue[1]!, commits: [] }],
    ["passed fresh without a passing attempt", "Revision", {
      ...tipRevision,
      checks: { ...tipRevision.checks, items: [{ ...tipRevision.checks.items[0]!, attempts: [] }] }
    }],
    ["a proof of another revision", "Revision", { ...tipRevision, proof, verification: "verified" }],
    ["a proof on an unverified revision", "Revision", { ...tipRevision, proof: { ...proof, oid: tipRevision.oid } }],
    ["a catastrophic break labelled non-catastrophic", "CacheSignal", {
      ...signals[1]!,
      kind: "false_hit_soundness_break"
    }],
    ["a catastrophic signal without its repair", "CacheSignal", { ...signals[0]!, repairId: undefined }],
    ["a silenced signal naming no silence", "CacheSignal", { ...signals[2]!, silenceId: null }],
    ["a silence named by an unsilenced signal", "CacheSignal", { ...signals[1]!, silenceId: "sil-019" }],
    ["an applied fix that says nothing", "CacheSignal", { ...signals[1]!, fixSummary: null }],
    ["a catastrophic silence", "CacheSilence", { ...silence("s"), allowedSeverity: "catastrophic" }],
    ["a silence of a catastrophic kind", "CacheSilence", { ...silence("s"), kind: "cas_integrity_mismatch" }],
    ["an extra member", "Proof", { ...proof, fresh: true }]
  ]

  it.each(lies)("rejects %s", (_, name, value) => {
    expect(decodeBody(name, value).ok).toBe(false)
  })

  it("rejects the event lies", () => {
    const event = (type: string, data: unknown) => ({
      v: 1,
      id: "ev_1",
      repo: "press",
      line: "main",
      seq: 1,
      rev: 7,
      epoch: 2,
      at: "2026-12-30T14:02:41.000Z",
      type,
      data
    })
    const unrun = { oid: oidOf("b2"), pr: 42, decisionId: "dec2", group: groupOf(1) }
    expect(decodeBody("Event", event("commit.unrun", unrun)).ok).toBe(true)
    expect(decodeBody("Event", event("commit.unrun", { ...unrun, group: { ...groupOf(1), review: "hold" } })).ok)
      .toBe(false)
    const finished = { oid: oidOf("d4"), state: "verified", counts: proof.counts, issue: null }
    expect(decodeBody("Event", event("verification.finished", finished)).ok).toBe(true)
    for (const state of ["running", "pending", "not_requested"]) {
      expect(decodeBody("Event", event("verification.finished", { ...finished, state })).ok).toBe(false)
    }
    expect(decodeBody("Event", event("head.safe", coldProof)).ok).toBe(true)
    expect(decodeBody("Event", event("head.safe", { ...coldProof, counts: { ...coldProof.counts, reused: 1 } })).ok)
      .toBe(false)
    expect(decodeBody("Event", event("no.such.type", {})).ok).toBe(false)
  })

  it("requires exactly one of id or key to look up an operation", () => {
    expect(decodeInput("operation", { id: "op_1" }).ok).toBe(true)
    expect(decodeInput("operation", { key: "k1" }).ok).toBe(true)
    expect(decodeInput("operation", {}).ok).toBe(false)
    expect(decodeInput("operation", { id: "op_1", key: "k1" }).ok).toBe(false)
  })

  it("rejects unknown keys, paths and shell fields on every input", () => {
    expect(decodeInput("status", { path: "/etc/passwd" }).ok).toBe(false)
    expect(decodeInput("verify", { key: "k", rev: 0, oid: oidOf("x"), shell: "rm -rf /" }).ok).toBe(false)
    expect(decodeInput("verify", { key: "k", rev: 0, oid: "HEAD" }).ok).toBe(false)
    expect(decodeInput("configure", { key: "k", rev: 0, patch: {} }).ok).toBe(false)
    expect(decodeInput("configure", { key: "k", rev: 0, patch: { confidenceBps: 8999 } }).ok).toBe(false)
    expect(decodeInput("attach", { key: "k", rev: 0, history: "all" }).ok).toBe(true)
    expect(decodeInput("attach", { key: "k", rev: 0, history: 0 }).ok).toBe(false)
    expect(decodeOutput("settings", { confidenceBps: 9900 }).ok).toBe(false)
  })

  it("reports each structural failure with its path", () => {
    const schema = {
      type: "object",
      additionalProperties: false,
      properties: {
        name: { type: "string", minLength: 2, maxLength: 3, pattern: "^[a-z]+$" },
        size: { type: "integer", minimum: 1, maximum: 2 },
        ratio: { type: "number" },
        list: { type: "array", items: { type: "boolean" }, maxItems: 1 },
        nothing: { type: "null" },
        either: { oneOf: [{ type: "string" }, { type: "string", maxLength: 9 }] }
      },
      required: ["name"],
      minProperties: 2,
      maxProperties: 5
    }
    const messages = (value: unknown) => validate(schema, value).map((issue) => `${issue.path} ${issue.message}`)
    expect(messages("x")).toEqual(["/ must be object"])
    expect(messages({ name: "ab" })).toEqual(["/ has too few members"])
    expect(messages({ name: "ab", size: 1, ratio: 1, list: [], nothing: null, either: 1 })).toEqual([
      "/ has too many members",
      "/either must be string"
    ])
    expect(messages({ name: "A", size: 0 })).toEqual([
      "/name is too short",
      "/name has the wrong form",
      "/size is too small"
    ])
    expect(messages({ name: "abcd", size: 3, ratio: Infinity })).toEqual([
      "/name is too long",
      "/size is too large",
      "/ratio must be number"
    ])
    expect(messages({ size: 1.5, list: [true, 1] })).toEqual([
      "/name is required",
      "/size must be integer",
      "/list has too many items",
      "/list/1 must be boolean"
    ])
    expect(messages({ name: "ab", nothing: 0 })).toEqual(["/nothing must be null"])
    expect(messages({ name: "ab", either: "x" })).toEqual(["/either matches more than one variant"])
    expect(messages({ name: "ab", extra: 1 })).toEqual(["/extra is not allowed"])
    expect(validate({ type: "object", additionalProperties: { type: "integer" } }, { a: 1, b: "x" })).toEqual([
      { path: "/b", message: "must be integer" }
    ])
    expect(validate({ type: "boolean" }, true)).toEqual([])
    expect(validate({ type: "array", items: { type: "integer" } }, Array.from({ length: 500 }, (_, i) => i))).toEqual(
      []
    )
    expect(validate({ $ref: "#/$defs/Item" }, { ...queue[0]!, state: "ready", commits: [] })).toEqual([])
    expect(validate({ type: "string" }, "😀")).toEqual([])
  })
})

describe("P34 the command core", () => {
  const verify = (key: string, rev = 0, oid = unrunRevision.oid) => ({ key, rev, oid, cold: false })

  it("answers every read method for a reader and starts no work", () => {
    let line = store()
    for (const name of METHODS.filter((m) => method(m).scope === "read")) {
      const args = name === "inspect"
        ? { oid: tipRevision.oid }
        : name === "repair"
        ? { id: "r7" }
        : name === "operation"
        ? { key: "none" }
        : {}
      const result = execute(line, reader, name, args, NOW, "req")
      expect(result.dispatch).toBeNull()
      expect(result.store).toBe(line)
      if (name === "operation") expect(result.outcome).toMatchObject({ ok: false, error: { code: "missing" } })
      else expect(result.outcome.ok).toBe(true)
      line = result.store
    }
    expect(ok<{ scopes: ReadonlyArray<string> }>(execute(line, reader, "status", {}, NOW, "r")).scopes).toEqual([
      "read"
    ])
  })

  it("keeps the original UNRUN decision when a later verification adds an attempt", () => {
    const line = store()
    const before = ok<typeof unrunRevision>(execute(line, owner, "inspect", { oid: unrunRevision.oid }, NOW, "r"))
    expect(before.originalDecision.kind).toBe("unrun_ultra")
    const requested = execute(line, owner, "verify", verify("v1"), NOW, "r")
    expect(requested.dispatch).toMatchObject({ method: "verify", input: { oid: unrunRevision.oid } })
    const attempted = project(
      requested.store,
      {
        revisions: [tipRevision, {
          ...unrunRevision,
          verification: "verified",
          proof: { ...proof, oid: unrunRevision.oid },
          counts: proof.counts
        }]
      },
      [],
      NOW
    )
    if (!attempted.ok) throw new Error("refused")
    const after = ok<typeof unrunRevision>(
      execute(attempted.store, owner, "inspect", { oid: unrunRevision.oid }, NOW, "r")
    )
    expect(after.originalDecision).toEqual(unrunDecision(2))
    expect(after.verification).toBe("verified")
  })

  it("replays a repeated write, refuses a changed body and a stale revision, and recovers by key", () => {
    const first = execute(store(), owner, "configure", { key: "k1", rev: 0, patch: { confidenceBps: 9500 } }, NOW, "r1")
    const op = ok<Operation>(first)
    expect(op).toMatchObject({ id: `${OP}_1`, key: "k1", rev: 1, state: "done" })
    expect(first.store.settings.rev).toBe(1)
    // Another line numbers its own operations under its own prefix, so no two lines of a host share an id.
    const elsewhere = { ...store(), view: { ...view, status: { ...status, line: "other" } } }
    const other = ok<Operation>(
      execute(elsewhere, owner, "configure", { key: "k1", rev: 0, patch: { coldHours: 6 } }, NOW, "r")
    )
    expect(other.id).toMatch(/^op_[0-9a-f]{8}_1$/)
    expect(other.id).not.toBe(op.id)
    // The same key and body replays the original operation even after the revision moved.
    const replay = execute(
      first.store,
      owner,
      "configure",
      { key: "k1", rev: 0, patch: { confidenceBps: 9500 } },
      NOW,
      "r2"
    )
    expect(replay.outcome).toEqual({ ok: true, value: op, replayed: true })
    expect(replay.store).toBe(first.store)
    const changed = execute(
      first.store,
      owner,
      "configure",
      { key: "k1", rev: 0, patch: { confidenceBps: 9600 } },
      NOW,
      "r3"
    )
    expect(changed.outcome).toMatchObject({ ok: false, error: { code: "conflict", request: "r3" } })
    const stale = execute(
      first.store,
      owner,
      "configure",
      { key: "k2", rev: 0, patch: { coldHours: 6 } },
      NOW,
      "req_42"
    )
    expect(stale.outcome).toEqual({
      ok: false,
      error: {
        code: "stale",
        message: "The line advanced to revision 1.",
        remedy: "Refresh status and retry with a new key.",
        retryable: false,
        request: "req_42",
        currentRev: 1
      }
    })
    // Another principal's key is its own.
    expect(execute(first.store, { ...owner, id: "other" }, "operation", { key: "k1" }, NOW, "r").outcome.ok).toBe(false)
    expect(ok<Operation>(execute(first.store, owner, "operation", { key: "k1" }, NOW, "r"))).toEqual(op)
    expect(ok<Operation>(execute(first.store, owner, "operation", { id: op.id }, NOW, "r"))).toEqual(op)
    // After 30 days the key no longer replays.
    const later = execute(
      first.store,
      owner,
      "configure",
      { key: "k1", rev: 1, patch: { coldHours: 6 } },
      NOW + IDEMPOTENCY_TTL_MS,
      "r"
    )
    expect(ok<Operation>(later)).toMatchObject({ id: `${OP}_2`, rev: 2 })
  })

  it("announces every accepted operation and its settlement in order", () => {
    const sync = execute(store(), owner, "sync", { key: "s1", rev: 0 }, NOW, "r")
    const op = ok<Operation>(sync)
    expect(op).toMatchObject({ state: "accepted", seq: 1, oid: null, repair: null })
    expect(sync.dispatch).toEqual({ operation: op.id, method: "sync", input: { key: "s1", rev: 0 } })
    const done = settleOperation(sync.store, op.id, { state: "done" }, NOW + 1)!
    const events = ok<{ items: ReadonlyArray<{ type: string; data: Operation }> }>(
      execute(done, reader, "events", {}, NOW, "r")
    )
    expect(events.items.map((e) => [e.type, e.data.state, e.data.seq])).toEqual([
      ["operation.changed", "accepted", 1],
      ["operation.changed", "done", 2]
    ])
    expect(settleOperation(sync.store, "op_404", { state: "done" }, NOW)).toBeNull()
    const two = execute(done, owner, "sync", { key: "s2", rev: 0 }, NOW, "r")
    const settledSecond = settleOperation(two.store, `${OP}_2`, { state: "failed" }, NOW)!
    expect(settledSecond.operations.map((o) => o.state)).toEqual(["done", "failed"])
    expect(settleOperation(sync.store, op.id, { state: "done", issue: { code: "", message: "", remedy: "" } }, NOW))
      .toBeNull()
    const retry = execute(store(), owner, "retryRepair", { key: "rr", rev: 0, id: "r7" }, NOW, "r")
    expect(ok<Operation>(retry).repair).toBe("r7")
  })

  it("denies a missing grant, and run never reaches manage", () => {
    const runner: Principal = { id: "agent", scopes: ["read", "run"] }
    expect(execute(store(), runner, "verify", verify("v"), NOW, "r").outcome.ok).toBe(true)
    for (
      const [name, args] of [
        ["configure", { key: "c", rev: 0, patch: { ultra: "off" } }],
        ["unsilenceCache", { key: "u", rev: 0, silenceId: "sil-019", reason: "look" }],
        ["hint", { key: "h", rev: 0, text: "x" }],
        ["detach", { key: "d", rev: 0 }],
        ["enqueue", { key: "e", rev: 0, pr: 46, source: oidOf("s") }],
        ["retryRepair", { key: "r", rev: 0, id: "r7" }],
        ["attach", { key: "a", rev: 0 }]
      ] as const
    ) {
      expect(execute(store(), runner, name, args, NOW, "r").outcome).toMatchObject({
        ok: false,
        error: { code: "denied" }
      })
    }
  })

  it("unsilences an active silence and asks the host to revoke it in Layer 1", () => {
    const done = execute(
      store(),
      owner,
      "unsilenceCache",
      { key: "u", rev: 0, silenceId: "sil-019", reason: "look" },
      NOW,
      "r"
    )
    expect(ok<Operation>(done).state).toBe("done")
    expect(done.dispatch?.method).toBe("unsilenceCache")
    expect(done.store.view.silences.map((s) => s.status)).toEqual(["unsilenced_manual", "active", "expired"])
    const events = ok<{ items: ReadonlyArray<{ type: string }> }>(execute(done.store, reader, "events", {}, NOW, "r"))
    expect(events.items.map((e) => e.type)).toEqual(["cache.silence.invalidated", "operation.changed"])
    for (const silenceId of ["sil-019", "sil-001", "nope"]) {
      expect(
        execute(
          done.store,
          owner,
          "unsilenceCache",
          { key: `u-${silenceId}`, rev: 0, silenceId, reason: "x" },
          NOW,
          "r"
        ).outcome
      )
        .toMatchObject({ ok: false, error: { code: "missing" } })
    }
    const active = ok<{ items: ReadonlyArray<unknown> }>(
      execute(done.store, reader, "cacheSilences", { activeOnly: true }, NOW, "r")
    )
    expect(active.items).toHaveLength(1)
  })

  it("sets and clears the private hint, refusing a blank one", () => {
    const set = execute(store(), owner, "hint", { key: "h1", rev: 0, text: "Payments are fragile" }, NOW, "r")
    expect(ok<Operation>(set).rev).toBe(1)
    expect(ok<{ hasHint: boolean }>(execute(set.store, reader, "settings", {}, NOW, "r")).hasHint).toBe(true)
    expect(execute(store(), owner, "hint", { key: "h2", rev: 0, text: "  " }, NOW, "r").outcome).toMatchObject({
      ok: false,
      error: { code: "invalid" }
    })
  })

  it("pages every list, filters signals and refuses a malformed cursor", () => {
    const line = store()
    const page = ok<{ items: ReadonlyArray<{ pr: number }>; next: string | null }>(
      execute(line, reader, "queue", { limit: 3 }, NOW, "r")
    )
    expect([page.items.map((i) => i.pr), page.next]).toEqual([[41, 42, 43], "o3"])
    const rest = ok<{ items: ReadonlyArray<{ pr: number }>; next: string | null }>(
      execute(line, reader, "queue", { after: "o6", limit: 3 }, NOW, "r")
    )
    expect([rest.items.map((i) => i.pr), rest.next]).toEqual([[47, 48], null])
    expect(execute(line, reader, "repairs", { after: "zz" }, NOW, "r").outcome).toMatchObject({
      ok: false,
      error: { code: "invalid" }
    })
    const checks = ok<{ checks: { items: ReadonlyArray<unknown>; next: string | null } }>(
      execute(line, reader, "inspect", { oid: tipRevision.oid, limit: 5 }, NOW, "r")
    )
    expect([checks.checks.items.length, checks.checks.next]).toEqual([5, "o5"])
    expect(execute(line, reader, "inspect", { oid: tipRevision.oid, after: "bad" }, NOW, "r").outcome.ok).toBe(false)
    expect(execute(line, reader, "inspect", { oid: tipRevision.oid, epoch: 1 }, NOW, "r").outcome).toMatchObject({
      ok: false,
      error: { code: "missing" }
    })
    expect(execute(line, reader, "inspect", { oid: tipRevision.oid, epoch: 2 }, NOW, "r").outcome.ok).toBe(true)
    const probes = ok<{ probes: { items: ReadonlyArray<unknown> }; moves: { items: ReadonlyArray<unknown> } }>(
      execute(line, reader, "repair", { id: "r7", probesAfter: "o1", movesAfter: "o2" }, NOW, "r")
    )
    expect([probes.probes.items.length, probes.moves.items.length]).toEqual([2, 1])
    expect(execute(line, reader, "repair", { id: "r7", movesAfter: "x" }, NOW, "r").outcome.ok).toBe(false)
    expect(execute(line, reader, "repair", { id: "r404" }, NOW, "r").outcome).toMatchObject({
      ok: false,
      error: { code: "missing" }
    })
    const severe = ok<{ items: ReadonlyArray<{ id: string }> }>(
      execute(line, reader, "cacheSignals", { severity: "catastrophic" }, NOW, "r")
    )
    expect(severe.items.map((s) => s.id)).toEqual(["sig-901"])
    const classifier = ok<{ items: ReadonlyArray<{ id: string }> }>(
      execute(line, reader, "cacheSignals", { source: "classifier" }, NOW, "r")
    )
    expect(classifier.items.map((s) => s.id)).toEqual(["sig-019"])
  })

  it("answers 410 for an expired event cursor and keeps retention at 30 days", () => {
    let line = store()
    for (let i = 0; i < 3; i++) line = execute(line, owner, "sync", { key: `s${i}`, rev: 0 }, NOW + i, "r").store
    const aged: LineStore = { ...line, log: prune(line.log, NOW + 1 + RETENTION_MS) }
    expect(execute(aged, reader, "events", { after: 0 }, NOW, "req_7").outcome).toMatchObject({
      ok: false,
      error: { code: "expired", request: "req_7", retryable: false }
    })
    const recent = ok<{ items: ReadonlyArray<{ seq: number }>; more: boolean }>(
      execute(aged, reader, "events", { after: 2, limit: 1 }, NOW, "r")
    )
    expect(recent.items.map((e) => e.seq)).toEqual([3])
  })

  it("refuses invalid input and never shows an invalid read model", () => {
    expect(execute(store(), reader, "inspect", { oid: "HEAD" }, NOW, "r").outcome).toMatchObject({
      ok: false,
      error: { code: "invalid", message: "Invalid /oid" }
    })
    const corrupt: LineStore = { ...store(), view: { ...view, queue: [{ ...queue[0]!, commits: [] }] } }
    expect(execute(corrupt, reader, "queue", {}, NOW, "r").outcome).toMatchObject({
      ok: false,
      error: { code: "unknown", retryable: true }
    })
    const broken = project(store(), {}, [{ type: "commit.unrun", data: { oid: "x" } }], NOW)
    expect(broken).toEqual({ ok: false, type: "commit.unrun" })
    const badLine: LineStore = { ...store(), view: { ...view, status: { ...status, repo: "" } } }
    expect(execute(badLine, owner, "sync", { key: "s", rev: 0 }, NOW, "r").outcome).toMatchObject({
      ok: false,
      error: { code: "unknown" }
    })
  })

  it("builds every error body with its remedy", () => {
    for (const code of ERROR_CODES) {
      const error = failure(code, "m", "req")
      expect(decodeBody("Error", error).ok).toBe(true)
      expect(error.retryable).toBe(["limited", "unavailable", "unknown"].includes(code))
    }
  })
})
