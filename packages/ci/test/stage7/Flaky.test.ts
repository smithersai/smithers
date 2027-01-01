/**
 * P25 flaky: fail→pass, pass→fail, infrastructure timeouts, a provider outage and a stable red with a matching
 * failure fingerprint, driven through the real Layer 1 reducer and the real proof builder. Nothing promotes while an
 * incident is unresolved, no unresolved outcome drops a commit or writes a reusable result, the first failure and
 * its cause stay on the incident, and only a stable red confirmed independently (reproduced with the same
 * fingerprint, a green control below it, red alone on the anchor) is dropped. A flake clears only after two
 * independent fresh identical passes.
 */
import type { ExecutionEvidence } from "@smthrs/targets/ExecutionEvidence"
import { describe, expect, it } from "vitest"
import { proofOf } from "../../src/adapters/Build.ts"
import {
  answer,
  type Commit,
  denials,
  dropsOf,
  type Lock,
  type ProbeRole,
  promote,
  type Requested,
  requiredOf,
  type State,
  subjectAt,
  type Transition
} from "../../src/chain/index.ts"
import {
  commitAt,
  d,
  foldAll,
  history,
  HOST,
  line,
  measureReply,
  proofFor,
  redRows,
  reduce,
  schedule,
  simpleWorld
} from "../chain/harness.ts"

const world = simpleWorld(3)
const FIRST = d("first-failure")

type Outcome = { readonly outcome: "pass" | "fail" | "flaky" | "infra"; readonly fingerprint: string | null }
type Oracle = (role: ProbeRole, oid: string, count: number) => Outcome

interface Driven {
  readonly state: State
  readonly facts: ReadonlyArray<string>
  readonly roles: ReadonlyArray<ProbeRole>
  readonly probeKeys: ReadonlyArray<string>
  /** Every state the line passed through while an incident was open. */
  readonly during: ReadonlyArray<State>
}

const lockFor = (state: State): Lock => ({
  id: `L${state.lastFence + 1}`,
  owner: "repair",
  fence: state.lastFence + 1,
  expected: state.unsafeHead!,
  epoch: state.epoch,
  baseProof: state.safeHead?.proof ?? null,
  generation: state.generation,
  lease: "lease",
  incident: state.incident!.id
})

/** The captured commits above the dropped ones, replayed in order on the commit below the first drop. */
const survivors = (state: State): Array<Commit> => {
  const drops = new Set(dropsOf(state.incident!))
  const first = Math.min(...[...drops].map((oid) => state.spine.findIndex((entry) => entry.oid === oid)))
  let parent = state.spine[first - 1]!.oid
  return state.spine.slice(first).filter((entry) => !drops.has(entry.oid)).map((entry) => {
    const commit = {
      oid: `${entry.oid}r`,
      tree: `${entry.tree}r`,
      parents: [parent],
      order: entry.order,
      diff: d(entry.oid)
    }
    parent = commit.oid
    return commit
  })
}

/** Answer every reconciliation request with the oracle until none is left; measure requests are left unanswered. */
const drive = (start: Transition, oracle: Oracle): Driven => {
  let state = start.state
  const queue: Array<Requested> = [...start.requests]
  const facts = [...start.facts]
  const roles: Array<ProbeRole> = []
  const probeKeys: Array<string> = []
  const during: Array<State> = [state]
  while (queue.length > 0) {
    const request = queue.shift()!
    const demand = request.demand
    let next: Transition
    if (demand.kind === "probe") {
      const role = state.incident!.awaiting!.role
      roles.push(role)
      probeKeys.push(request.key)
      const reply = oracle(role, state.incident!.awaiting!.oid, roles.length)
      next = reduce(state, { tag: "Observed", reply: answer(request.key, demand.bracket, HOST, reply) })
    } else if (demand.kind === "acquire") {
      next = reduce(state, { tag: "Lease", op: "acquired", lock: lockFor(state) })
    } else if (demand.kind === "replace") {
      next = reduce(state, {
        tag: "Replaced",
        fence: state.headLock!.fence,
        intent: demand.intent,
        receipt: d(["receipt", demand.intent]),
        survivors: survivors(state),
        dropped: [...dropsOf(state.incident!)]
      })
    } else if (demand.kind === "release") {
      next = reduce(state, { tag: "Lease", op: "released", lock: state.headLock! })
    } else continue
    state = next.state
    facts.push(...next.facts)
    queue.push(...next.requests)
    if (state.incident !== null) during.push(state)
  }
  return { state, facts, roles, probeKeys, during }
}

/** c0 promoted, c1…c4 derived, the tip measured red with `FIRST`. */
const redTip = (): { readonly before: State; readonly red: Transition } => {
  const first = schedule(foldAll(line(), [commitAt(0)], world))
  const safe = reduce(first.state, measureReply(first.state, proofFor(first.state, "c0"))).state
  const measuring = schedule(foldAll(safe, history(4, 1), world))
  const tip = measuring.state.unsafeHead!
  const red = reduce(
    measuring.state,
    measureReply(measuring.state, proofFor(measuring.state, tip, redRows(["u1"], FIRST)))
  )
  return { before: measuring.state, red }
}

const pass: Outcome = { outcome: "pass", fingerprint: null }
const fail = (fingerprint = FIRST): Outcome => ({ outcome: "fail", fingerprint })

/** Nothing promotes, nothing is dropped and no proof is recorded while the incident is open. */
const expectHeld = (driven: Driven, before: State) => {
  for (const state of driven.during) {
    expect(state.safeHead).toEqual(before.safeHead)
    expect(state.spine.map((entry) => entry.oid)).toEqual(before.spine.map((entry) => entry.oid))
    expect(state.proofs).toEqual(before.proofs)
    expect(promote(state, proofFor(state, "c4")).refused).toContain("incident")
  }
}

describe("P25 flaky: unresolved outcomes never promote, drop or poison", () => {
  it("P25 fail→pass: a red tip that passes twice independently clears as a flake with no blame", () => {
    const { before, red } = redTip()
    expect(red.state.incident).toMatchObject({ trigger: "failure", fingerprint: FIRST, captured: "c4" })
    // The tip's red never comes back: every later run of every commit passes.
    const driven = drive(red, () => pass)
    expectHeld(driven, before)
    // Exactly two fresh probes of the suspect, each its own independent request, both passing identically.
    const clearing = driven.roles.flatMap((role, i) => role === "reproduce" || role === "flake" ? [i] : [])
    expect(clearing.map((i) => driven.roles[i])).toEqual(["reproduce", "flake"])
    expect(new Set(clearing.map((i) => driven.probeKeys[i])).size).toBe(2)
    expect(driven.facts).toContain("flake_cleared:c4")
    expect(driven.state.closed.at(-1)).toMatchObject({ outcome: "flake_cleared", blamed: [] })
    expect(driven.state.spine.map((entry) => entry.oid)).toEqual(before.spine.map((entry) => entry.oid))
  })

  it("P25 a single fresh pass never clears a flake incident", () => {
    const { red } = redTip()
    const driven = drive(red, (role) => role === "flake" ? { outcome: "infra", fingerprint: null } : pass)
    // The second pass never came: the incident halts open, still holding the first failure and its cause.
    expect(driven.state.incident).not.toBeNull()
    expect(driven.state.incident!.fingerprint).toBe(FIRST)
    expect(driven.facts).not.toContain("flake_cleared:c4")
    expect(driven.state.closed).toEqual(red.state.closed)
  })

  it("P25 pass→fail: a suspect that passes then fails halts as unstable, blaming and dropping nothing", () => {
    const { before, red } = redTip()
    const driven = drive(red, (role) => role === "flake" ? fail() : role === "reproduce" ? pass : fail())
    expectHeld(driven, before)
    expect(driven.facts).toContain("conflict:unstable")
    expect(driven.state.incident).toMatchObject({ phase: "conflict", blamed: [], fingerprint: FIRST })
    // The first failure stays on the record beside the probes that contradicted it.
    expect(driven.state.incident!.probes.map((probe) => [probe.role, probe.outcome])).toContainEqual(["flake", "fail"])
  })

  it("P25 infra timeout: repeated infrastructure outcomes halt as indeterminate without blame", () => {
    const { before, red } = redTip()
    const driven = drive(red, (role) => role === "midpoint" ? { outcome: "infra", fingerprint: null } : fail())
    expectHeld(driven, before)
    expect(driven.facts).toContain("conflict:indeterminate")
    expect(driven.roles.filter((role) => role === "midpoint")).toHaveLength(3)
    expect(driven.state.incident).toMatchObject({ blamed: [], fingerprint: FIRST })
  })

  it("P25 provider outage: a suspect that can never be reproduced blames nobody", () => {
    const { before, red } = redTip()
    const outage: Oracle = (role) => role === "reproduce" ? { outcome: "infra", fingerprint: null } : fail()
    const driven = drive(red, outage)
    expectHeld(driven, before)
    expect(driven.facts).toContain("conflict:indeterminate")
    expect(driven.roles.filter((role) => role === "reproduce")).toHaveLength(3)
    expect(driven.state.incident!.blamed).toEqual([])
    // A mixed flaky answer is retried, never counted as a verdict.
    const mixed = drive(
      redTip().red,
      (role, _oid, n) => role === "midpoint" && n === 1 ? { outcome: "flaky", fingerprint: null } : fail()
    )
    expect(mixed.roles.slice(0, 2)).toEqual(["midpoint", "midpoint"])
  })

  it("P25 a red reproduced under another fingerprint blames nobody", () => {
    const { before, red } = redTip()
    const driven = drive(red, (role) => role === "reproduce" ? fail(d("another-failure")) : fail())
    expectHeld(driven, before)
    expect(driven.facts).toContain("conflict:fingerprint")
    expect(driven.state.incident!.blamed).toEqual([])
  })

  it("P25 stable red with matching fingerprint and independent causal confirmation drops only the culprit", () => {
    const { before, red } = redTip()
    // c4 introduced the failure: anything with c4 applied fails with the first fingerprint, anything without passes.
    const driven = drive(
      red,
      (role, oid) => role === "control" || oid === "c3" || (role !== "suspect_only" && oid < "c4") ? pass : fail()
    )
    const confirming = driven.roles.filter((role) => role !== "midpoint" && role !== "audit")
    expect(confirming).toEqual(["reproduce", "control", "suspect_only"])
    expect(driven.facts).toContain("blame:c4")
    expect(driven.state.closed.at(-1)).toMatchObject({ outcome: "dropped", blamed: ["c4"] })
    expect(driven.state.spine.map((entry) => entry.oid)).toEqual(before.spine.slice(0, -1).map((entry) => entry.oid))
  })
})

describe("P25 flaky attempts inside one run", () => {
  const state = foldAll(line(), [commitAt(0), commitAt(1)], world)
  const entry = state.spine.find((candidate) => candidate.oid === "c1")!
  const measuring = schedule(state)
  const evidence = (
    attempts: (unit: string) => ExecutionEvidence["targets"][number]["attempts"]
  ): ExecutionEvidence => {
    const targets = entry.units.map((unit) => ({
      label: `//:${unit.id}`,
      rule: "Shell.Test",
      runStatus: "ran" as const,
      status: "passed_fresh" as const,
      fresh: true,
      key: d(["key", unit.id]),
      plannedKey: d(["key", unit.id]),
      inputs: unit.inputs,
      outputs: d(["stored", unit.id]),
      witness: null,
      dependencies: [],
      durationMs: 9,
      ...(attempts(unit.id) === undefined ? {} : { attempts: attempts(unit.id)! })
    }))
    return {
      version: 1,
      session: "flaky-session",
      request: d("request"),
      verb: "ci",
      patterns: targets.map((target) => target.label),
      cold: true,
      cacheReads: 0,
      ok: true,
      receipt: d("receipt"),
      targets,
      lookups: []
    }
  }
  const proofFrom = (run: ExecutionEvidence) =>
    proofOf(run, {
      subject: subjectAt(measuring.state, entry),
      units: entry.units,
      required: requiredOf(entry.obligations).map((obligation) => obligation.id),
      issuer: HOST,
      issuedSeq: measuring.state.seq,
      fresh: true,
      observed: new Map(entry.units.map((unit) => [unit.id, unit.inputs])),
      proofs: []
    })

  it("P25 a fail→pass attempt pair in one run is carried into the proof and never promotes or records reuse", () => {
    const flaky = proofFrom(evidence((unit) =>
      unit === "u1"
        ? [{ attempt: 1, status: "failed", exitCode: 1, durationMs: 4 }, {
          attempt: 2,
          status: "passed_fresh",
          exitCode: 0,
          durationMs: 5
        }]
        : [{ attempt: 1, status: "passed_fresh", exitCode: 0, durationMs: 9 }]
    ))
    expect(flaky.rows.find((row) => row.unit === "u1")).toMatchObject({ tries: ["fail", "pass"], exit: 0 })
    const denied = reduce(measuring.state, measureReply(measuring.state, flaky))
    expect(denied.facts).toEqual(["denied:clean_attempts:u1"])
    expect(denied.state.safeHead).toBeNull()
    // Zero poisoned writes: nothing the flaky run produced becomes a source a later hit can reuse.
    expect(denied.state.proofs).toEqual([])
    const clean = proofFrom(evidence(() => [{ attempt: 1, status: "passed_fresh", exitCode: 0, durationMs: 9 }]))
    expect(reduce(measuring.state, measureReply(measuring.state, clean)).facts).toEqual(["promoted:c1"])
  })

  it("P25 a failing final attempt keeps the exit its process ended with", () => {
    const red = proofFrom({
      ...evidence(() => undefined),
      ok: false,
      targets: evidence(() => undefined).targets.map((target, i) =>
        i === 0
          ? {
            ...target,
            runStatus: "failed" as const,
            status: "failed" as const,
            fresh: false,
            outputs: null,
            attempts: [{ attempt: 1, status: "failed" as const, exitCode: 7, durationMs: 9 }]
          }
          : target
      )
    })
    expect(red.rows[0]).toMatchObject({ status: "failed", tries: ["fail"], exit: 7 })
    const current = { ...measuring.state }
    expect(
      denials(red, {
        subject: subjectAt(current, entry),
        obligations: entry.obligations,
        units: entry.units,
        issuers: current.issuers,
        openTraps: [],
        revoked: [],
        taint: [],
        admissible: []
      }).map((denial) => denial.condition)
    ).toContain("receipt_ok_exit_zero")
  })
})
