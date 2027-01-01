/**
 * A deterministic, clock-free test host for Layer 1: fixed inspections and
 * analyses, attested proofs built from the line's own authority, and a probe
 * oracle driven by a fault model. No mocks: every reply goes through the real
 * reducer's admission checks.
 */

import {
  answer,
  canonicalDigest,
  type Commit,
  derive,
  type Done,
  drain,
  HOST_FEATURE_COUNT,
  initialState,
  type Inspection,
  type Issuer,
  type Need,
  type Proof,
  proofId,
  reduce,
  type Refusal,
  type Requested,
  type Result,
  resume,
  schedule,
  type State,
  subjectAt,
  subjectDigest,
  type Transition,
  type Unit
} from "../../src/chain/index.ts"
import { coverageOf } from "../../src/chain/Proof.ts"

export const HOST = "host"

export const everything: Issuer = {
  id: HOST,
  capabilities: [
    "inspect",
    "proposeTools",
    "analyze",
    "measure",
    "probe",
    "quarantineCache",
    "proposeCacheFix",
    "judgeBenignRecurrence",
    "acquire",
    "replace",
    "release",
    "proof"
  ]
}

export const line = (tenant = "acme", extra: Partial<Parameters<typeof initialState>[0]> = {}): State =>
  initialState({ tenant, repo: "repo", line: "main", issuers: [everything], ...extra })

export const d = (value: unknown): string => canonicalDigest(value)

/** A world: how each tree inspects and analyzes. */
export interface World {
  readonly units: (commit: Commit) => ReadonlyArray<Unit>
  readonly workflows?: (commit: Commit) => Inspection["workflows"]
  readonly removals?: (commit: Commit) => Inspection["removals"]
  readonly env?: (commit: Commit) => string
  readonly values?: (commit: Commit, unit: string) => ReadonlyArray<number | null>
  readonly diffKnown?: (commit: Commit) => boolean
  readonly changedFiles?: (commit: Commit) => ReadonlyArray<string>
  readonly assumptions?: (commit: Commit) => ReadonlyArray<import("../../src/chain/index.ts").Assumption>
}

export const unit = (id: string, deps: ReadonlyArray<string> = [], salt = ""): Unit => ({
  id,
  rule: "vitest",
  attrs: d(["attrs", id, salt]),
  deps,
  inputs: d(["inputs", id, salt]),
  outputs: d(["outputs", id]),
  boundary: "hard",
  capabilities: d(["caps", id])
})

export const origin = (job: string) => ({
  source: ".github/workflows/ci.yml",
  job,
  event: "push",
  matrixTyped: d(["matrix", job]),
  step: "run",
  machine: "ubuntu-latest",
  requiredBy: ["branch-protection"]
})

const defaultWorkflows = (units: ReadonlyArray<Unit>): Inspection["workflows"] => [{
  origin: origin("test"),
  condition: "yes",
  conditionProof: null,
  units: units.map((u) => u.id),
  equivalence: null,
  blocker: null
}]

export const simpleWorld = (count = 4): World => ({
  units: () => Array.from({ length: count }, (_, i) => unit(`u${i}`, i === 0 ? [] : [`u${i - 1}`]))
})

export const inspectionOf = (world: World, commit: Commit): Inspection => {
  const units = world.units(commit)
  return {
    inventory: d(["inventory", commit.tree]),
    labels: d("labels"),
    platform: d("linux-x64"),
    env: world.env?.(commit) ?? d("env"),
    declarations: [],
    units: [...units],
    workflows: [...(world.workflows?.(commit) ?? defaultWorkflows(units))],
    removals: [...(world.removals?.(commit) ?? [])]
  }
}

export const defaultValues = (commit: Commit, unitId: string): ReadonlyArray<number> =>
  Array.from(
    { length: HOST_FEATURE_COUNT },
    (_, i) => ((i * 7 + unitId.charCodeAt(unitId.length - 1) + commit.order) % 10) / 40
  )

export const analysisOf = (world: World, commit: Commit, units: ReadonlyArray<Unit>) => ({
  diffKnown: world.diffKnown?.(commit) ?? true,
  changedFiles: [...(world.changedFiles?.(commit) ?? [`src/${commit.oid}.ts`])],
  units: units.map((u) => ({
    unit: u.id,
    durationMs: 1000 + u.id.length * 10,
    values: [...(world.values?.(commit, u.id) ?? defaultValues(commit, u.id))]
  })),
  assumptions: [...(world.assumptions?.(commit) ?? [])]
})

export const commitAt = (i: number, overrides: Partial<Commit> = {}): Commit => ({
  oid: `c${i}`,
  tree: `t${i}`,
  parents: i === 0 ? [] : [`c${i - 1}`],
  order: i,
  diff: d(["diff", i]),
  ...overrides
})

/** Fold one commit through derive/resume with the world's replies. */
export const fold = (state: State, commit: Commit, world: World, onNeed?: (need: Need) => void): Done | Refusal => {
  let result: Need | Done | Refusal = derive(state, commit)
  while (result.tag === "need") {
    const need: Need = result
    onNeed?.(need)
    const payload = need.demand.kind === "inspect"
      ? inspectionOf(world, need.resume.commit)
      : analysisOf(world, need.resume.commit, inspectionOf(world, need.resume.commit).units)
    const subject = need.demand.kind === "inspect" ? need.demand.tree : (need.demand as { graph: string }).graph
    result = resume(state, need.resume, answer(need.key, subject, HOST, payload))
  }
  return result
}

export const foldAll = (state: State, commits: ReadonlyArray<Commit>, world: World): State =>
  commits.reduce((s, c) => {
    const r = fold(s, c, world)
    if (r.tag !== "done") throw new Error(`refused ${c.oid}: ${r.reason}`)
    return r.state
  }, state)

export const history = (n: number, start = 0): ReadonlyArray<Commit> =>
  Array.from({ length: n }, (_, k) => commitAt(start + k))

/** A valid, complete proof of `oid` built from the line's own authority. */
export const proofFor = (
  state: State,
  oid: string,
  edit: (rows: Array<Result>) => Array<Result> = (rows) => rows,
  overrides: Partial<Proof> = {}
): Proof => {
  const entry = state.spine.find((e) => e.oid === oid)!
  // A build attests the inputs it observed on the checkout it ran, its own action key and the outputs it produced.
  const rows = edit(entry.units.map((u) => {
    const key = d(["key", u.id, u.inputs])
    const outputs = d(["produced", u.id, u.outputs])
    return {
      unit: u.id,
      inputs: u.inputs,
      key,
      status: "passed_fresh" as const,
      attempt: "a1",
      tries: ["pass" as const],
      exit: 0,
      outputs,
      witness: d(["witness", u.id]),
      sourceProof: null,
      failure: null
    }
  }))
  const body = {
    subject: subjectAt(state, entry),
    required: entry.obligations.filter((o) => !(o.condition === "no" && o.conditionProof !== null)).map((o) => o.id),
    rows,
    receipt: { digest: d(["receipt", oid]), ok: true, units: rows.length },
    coverage: coverageOf(rows),
    recorder: d("recorder"),
    fresh: true,
    processExit: 0,
    issuer: HOST,
    issuedSeq: state.seq,
    ...overrides
  }
  return { ...body, id: proofId(body) }
}

/** Re-address a proof after editing it. */
export const reseal = (proof: Proof): Proof => ({ ...proof, id: proofId(proof) })

export const measureReply = (state: State, proof: Proof) => {
  const v = state.verifying!
  return { tag: "Observed" as const, reply: answer(v.key, v.subject, HOST, proof) }
}

export const redRows = (units: ReadonlyArray<string>, fingerprint: string) => (rows: Array<Result>) =>
  rows.map((row) =>
    units.includes(row.unit)
      ? { ...row, status: "failed" as const, tries: ["fail" as const], failure: fingerprint }
      : row
  )

export const requestOf = (t: Transition | { readonly requests: ReadonlyArray<Requested> }, kind: string) =>
  t.requests.find((r) => r.demand.kind === kind)

export { drain, reduce, schedule, subjectDigest }
