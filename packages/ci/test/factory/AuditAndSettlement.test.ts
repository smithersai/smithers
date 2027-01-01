/**
 * P22 cold audits, P23 protected settlement and P24 revocation of settled history.
 */
import { describe, expect, it } from "vitest"
import {
  type Ancestor,
  auditKey,
  COLD_LAYERS,
  dueTime,
  finish,
  holdsSettlement,
  reconfigure,
  startClock,
  tick,
  untaintedAnchor,
  zeroReads
} from "../../src/factory/AuditClock.ts"
import {
  decide,
  forwardRepairs,
  localSettlement,
  reconcileLostAck,
  revokeSettled,
  settled,
  type SettleInput
} from "../../src/factory/Settlement.ts"
import { DAY0, oidOf } from "./fixtures.ts"

const H = 3_600_000
const cold = Object.fromEntries(COLD_LAYERS.map((layer) => [layer, 0]))
const C = (i: number) => oidOf(`C${i}`)

/** C0..C7: C4 reused a stale hit, so C4–C6 rest on it; C3 is the latest independent untainted step. */
const history: ReadonlyArray<Ancestor> = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
  oid: C(i),
  independent: i !== 4,
  tainted: i >= 4 && i <= 6
}))

describe("P22 cold audit clock", () => {
  it("falls due exactly once at 24 h, across restarts, and snapshots the due safe head", () => {
    const clock = startClock("orchard/press/main", 24, DAY0)
    expect(dueTime(clock)).toBe(DAY0 + 24 * H)
    expect(tick(clock, DAY0 + 24 * H - 1000, { oid: C(6), proof: "p6" }).started).toBeNull()
    expect(holdsSettlement(clock, DAY0 + 24 * H - 1000)).toBe(false)
    const due = tick(clock, DAY0 + 24 * H, { oid: C(6), proof: "p6" })
    expect(due.started).toEqual({
      key: auditKey("orchard/press/main", DAY0 + 24 * H, 0),
      dueTime: DAY0 + 24 * H,
      cadenceGen: 0,
      subject: { oid: C(6), proof: "p6" }
    })
    // Two restarts replay the tick from the stored clock: the same audit, never a second one.
    const restarted = tick(due.clock, DAY0 + 24 * H + 5000, { oid: C(7), proof: "p7" })
    expect(restarted.started).toBeNull()
    expect(restarted.clock.pending!.subject.oid).toBe(C(6))
    expect(tick(restarted.clock, DAY0 + 30 * H, { oid: C(7), proof: "p7" }).started).toBeNull()
    expect(holdsSettlement(due.clock, DAY0 + 24 * H)).toBe(true)
    // A replayed start of an audit that already finished is ignored.
    const done = finish(due.clock, { key: due.started!.key, at: DAY0 + 25 * H, passed: true, reads: cold, history })!
    expect(tick({ ...done.clock, anchorAt: DAY0 }, DAY0 + 26 * H, { oid: C(7), proof: "p7" }).started).toBeNull()
  })

  it("waits for a safe head before snapshotting, and holds settlement while overdue offline", () => {
    const clock = startClock("l", 24, DAY0)
    const offline = tick(clock, DAY0 + 72 * H, null)
    expect(offline.started).toBeNull()
    expect(holdsSettlement(offline.clock, DAY0 + 72 * H)).toBe(true)
    const reconnected = tick(offline.clock, DAY0 + 73 * H, { oid: C(6), proof: "p6" })
    expect(reconnected.started!.dueTime).toBe(DAY0 + 24 * H)
  })

  it("passes only with zero reads from every cache layer", () => {
    expect(zeroReads(cold)).toBe(true)
    expect(zeroReads({ ...cold, peer: 1 })).toBe(false)
    const { action_cache: _, ...partial } = cold
    expect(zeroReads(partial)).toBe(false)
    const clock = tick(startClock("l", 24, DAY0), DAY0 + 24 * H, { oid: C(6), proof: "p6" })
    const key = clock.started!.key
    const dirty = finish(clock.clock, {
      key,
      at: DAY0 + 25 * H,
      passed: true,
      reads: { ...cold, engine_memo: 3 },
      history
    })
    expect(dirty).toEqual({ clock: clock.clock, result: { kind: "invalid", reason: "cache_read" } })
    const passed = finish(clock.clock, { key, at: DAY0 + 25 * H, passed: true, reads: cold, history })!
    expect(passed.result).toEqual({ kind: "passed" })
    expect(passed.clock.pending).toBeNull()
    expect(dueTime(passed.clock)).toBe(DAY0 + 49 * H)
    expect(finish(passed.clock, { key, at: DAY0, passed: true, reads: cold, history })).toBeNull()
    expect(finish(clock.clock, { key: "other", at: DAY0, passed: true, reads: cold, history })).toBeNull()
  })

  it("anchors a failed audit at the latest independent untainted ancestor, not the empty range after the subject", () => {
    const clock = tick(startClock("l", 24, DAY0), DAY0 + 24 * H, { oid: C(6), proof: "p6" })
    const failed = finish(clock.clock, {
      key: clock.started!.key,
      at: DAY0 + 25 * H,
      passed: false,
      reads: cold,
      history
    })!
    expect(failed.result).toEqual({ kind: "failed", anchor: C(3) })
    expect(untaintedAnchor(history, C(7))).toBe(C(3))
    expect(untaintedAnchor(history.map((a) => ({ ...a, tainted: true })), C(6))).toBeNull()
    // A subject missing from the history has no earlier anchor: the audit fails closed instead of picking the tip.
    expect(untaintedAnchor(history, oidOf("elsewhere"))).toBeNull()
  })

  it("returns no anchor for a subject absent from the history, even with independent entries around it", () => {
    const sparse = [
      { oid: "C3", independent: true, tainted: false },
      { oid: "C7", independent: true, tainted: false }
    ]
    expect(untaintedAnchor(sparse, "C6")).toBeNull()
    expect(untaintedAnchor(sparse, "C7")).toBe("C3")
    expect(untaintedAnchor(sparse, "C3")).toBeNull()
  })

  it("starts a new cadence generation when the cadence changes", () => {
    const clock = startClock("l", 24, DAY0)
    expect(reconfigure(clock, 24)).toBe(clock)
    const faster = reconfigure(clock, 6)
    expect(faster).toMatchObject({ coldHours: 6, cadenceGen: 1 })
    expect(dueTime(faster)).toBe(DAY0 + 6 * H)
    expect(auditKey("l", 1, 0)).not.toBe(auditKey("l", 1, 1))
  })
})

const ready = (change: Partial<SettleInput> = {}): SettleInput => ({
  preference: "safe",
  connected: true,
  accessOk: true,
  actual: C(0),
  proof: { id: "p3", oid: C(3), epoch: 2, revoked: false },
  epoch: 2,
  descends: true,
  auditCurrent: true,
  reviewsSatisfied: true,
  mintsNewSha: false,
  recovering: false,
  disputed: null,
  ...change
})

describe("P23 protected settlement", () => {
  it("fast-forwards GitHub main to the certified safe head only", () => {
    expect(decide(ready())).toEqual({ kind: "fast_forward", from: C(0), to: C(3) })
    expect(decide(ready({ actual: null }))).toEqual({ kind: "fast_forward", from: null, to: C(3) })
  })

  it.each(
    [
      [{ connected: false }, "local", "Local only (no GitHub writes)"],
      [{ disputed: C(3) }, "contested", `Disputed ${C(3)} · waiting for a verified repair`],
      [{ preference: "paused" }, "paused", "Paused by preference"],
      [{ accessOk: false }, "paused", "Access revoked"],
      [{ recovering: true }, "waiting", "Repair in progress"],
      [{ proof: null }, "waiting", "No verified safe head"],
      [{ proof: { id: "p3", oid: C(3), epoch: 2, revoked: true } }, "waiting", "Proof no longer current"],
      [{ epoch: 3 }, "waiting", "Proof no longer current"],
      [{ actual: C(3) }, "settled", "Up to date"],
      [{ auditCurrent: false }, "waiting", "Cold audit due"],
      [{ reviewsSatisfied: false }, "waiting", "Required reviews missing"],
      [{ mintsNewSha: true }, "waiting", "GitHub would create an unverified SHA"],
      [{ descends: false }, "waiting", "External base changed · replanning"]
    ] as const
  )("holds on %o", (change, state, reason) => {
    expect(decide(ready(change as Partial<SettleInput>))).toEqual({ kind: "none", state, reason })
  })

  it("resolves a lost acknowledgement by reading the ref, never by a blind second write", () => {
    const write = { from: C(0), to: C(3) }
    expect(reconcileLostAck(write, C(3))).toBe("settled")
    expect(reconcileLostAck(write, C(0))).toBe("retry")
    expect(reconcileLostAck(write, C(9))).toBe("conflict")
    expect(reconcileLostAck({ from: null, to: C(3) }, null)).toBe("retry")
  })
})

describe("P24 revocation after settlement", () => {
  it("contests the disputed GitHub SHA, freezes settlement and resumes only on a verified forward repair", () => {
    const github = settled(C(3))
    expect(localSettlement()).toMatchObject({ state: "local", actual: null })
    const contested = revokeSettled(github, [C(2), C(3)])
    expect(contested).toEqual({
      state: "contested",
      actual: C(3),
      target: null,
      reason: `Disputed ${C(3)} · proof revoked`,
      disputed: C(3)
    })
    expect(
      decide(
        ready({ actual: C(3), disputed: contested.disputed, proof: { id: "p0", oid: C(0), epoch: 3, revoked: false } })
      )
    )
      .toMatchObject({ kind: "none", state: "contested" })
    expect(revokeSettled(github, [C(2)])).toBe(github)
    expect(revokeSettled(localSettlement(), [C(2)])).toEqual(localSettlement())
    expect(forwardRepairs(contested, { parents: [C(3)], verified: true })).toBe(true)
    expect(forwardRepairs(contested, { parents: [C(3)], verified: false })).toBe(false)
    expect(forwardRepairs(contested, { parents: [C(0)], verified: true })).toBe(false)
    expect(forwardRepairs(github, { parents: [C(3)], verified: true })).toBe(false)
    expect(settled(C(8))).toEqual({ state: "settled", actual: C(8), target: null, reason: null, disputed: null })
  })
})
