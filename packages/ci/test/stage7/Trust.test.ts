/**
 * P26 trust: identical action keys across tenants, branches and untrusted forks beside an approved default branch;
 * conflicting action-cache documents, a truncated content chunk, a bad output digest, a changed absent path, a stale
 * co-build owner and an unavailable cache; a non-hermetic required check; and forged signed proofs. Nothing crosses a
 * trust boundary, suspect results never justify a hit, a blocked required check never settles, a cold proof is
 * measured rather than claimed, and a forged proof is refused even as a line's first.
 */
import * as ExecutionEvidence from "@smthrs/targets/ExecutionEvidence"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { describe, expect, it } from "vitest"
import { type BuildEngine, measuredCold, proofOf, runSynthesized, sourceOf } from "../../src/adapters/Build.ts"
import { signingKeyOf, signingOf } from "../../src/api/LocalRuntime.ts"
import {
  answer,
  coverageOf,
  type Current,
  currentFor,
  denials,
  initialState,
  isStrict,
  promote,
  type Proof,
  Proof as ProofSchema,
  proofId,
  type Result,
  sign,
  type State,
  subjectAt,
  trustScopeOf,
  verify
} from "../../src/chain/index.ts"
import {
  commitAt,
  d,
  everything,
  foldAll,
  HOST,
  line,
  measureReply,
  origin,
  proofFor,
  reduce,
  reseal,
  schedule,
  simpleWorld,
  type World
} from "../chain/harness.ts"
import { temp } from "../execution/host.ts"

const world = simpleWorld(3)
const commits = [commitAt(0), commitAt(1), commitAt(2)]
const recover = (proof: Proof): Proof => reseal({ ...proof, coverage: coverageOf(proof.rows) })
const conditions = (proof: Proof, current: Current) => denials(proof, current).map((x) => `${x.condition}:${x.detail}`)

/** A line with c0…c2 derived and c1 promoted by a fresh proof. */
const proved = (state: State) => {
  const folded = foldAll(state, commits.slice(0, 2), world)
  const measuring = schedule(folded)
  const fresh = proofFor(measuring.state, "c1")
  const promoted = reduce(measuring.state, measureReply(measuring.state, fresh))
  expect(promoted.facts).toEqual(["promoted:c1"])
  return { state: foldAll(promoted.state, [commits[2]!], world), fresh }
}

/** A proof of c2 on `state` whose first row claims a hit on `from`'s row for the same unit. */
const hitOn = (state: State, from: Proof): Proof =>
  recover(reseal(proofFor(state, "c2", (rows) =>
    rows.map((row, i) => {
      if (i !== 0) return row
      const source = from.rows.find((candidate) => candidate.unit === row.unit)!
      return { ...row, status: "reused", key: source.key, outputs: source.outputs, sourceProof: from.id }
    }), { fresh: false })))

describe("P26 trust: identical keys never cross a trust boundary", () => {
  const main = proved(line("acme"))
  const tenant = proved(line("globex"))
  const fork = proved(line("acme", { trust: d("untrusted-fork") }))
  const branch = proved(initialState({ tenant: "acme", repo: "repo", line: "feature", issuers: [everything] }))

  it("P26 every tenant, branch and fork reads its own partition though their keys are identical", () => {
    expect(new Set([main, tenant, fork, branch].map((x) => trustScopeOf(x.state))).size).toBe(4)
    // The same tree planned the same units under the same keys everywhere.
    expect(new Set([main, tenant, fork, branch].map((x) => x.fresh.rows.map((row) => row.key).join()))).toHaveProperty(
      "size",
      1
    )
  })

  it("P26 the approved default branch reuses its own proof, and no other line can", () => {
    const own = hitOn(main.state, main.fresh)
    expect(conditions(own, currentFor(main.state, "c2")!)).toEqual([])
    const unit = own.rows[0]!.unit
    for (const other of [tenant, fork, branch]) {
      // A hit on the default branch's proof finds no source in another line's own authority.
      const foreign = hitOn(other.state, main.fresh)
      expect(conditions(foreign, currentFor(other.state, "c2")!)).toContain(`admissible_rows:${unit}:reused`)
      // What a line may reuse is only ever its own proof of the same key, never the default branch's.
      expect(sourceOf(other.state.proofs, other.state.trust, foreign.rows[0]!)).toBe(other.fresh.id)
      expect(other.fresh.id).not.toBe(main.fresh.id)
    }
    // Even shown the default branch's record (a shared backend), an untrusted fork's hit is refused by trust.
    const shared = { ...currentFor(fork.state, "c2")!, admissible: [...fork.state.proofs, ...main.state.proofs] }
    expect(conditions(hitOn(fork.state, main.fresh), shared)).toContain(`admissible_rows:${unit}:reused`)
    expect(sourceOf(shared.admissible, fork.state.trust, own.rows[0]!)).toBe(fork.fresh.id)
    expect(sourceOf(main.state.proofs, fork.state.trust, own.rows[0]!)).toBeNull()
  })

  it("P26 conflicting action-cache documents and a bad output digest never justify a hit", () => {
    const current = currentFor(main.state, "c2")!
    const unit = main.fresh.rows[0]!.unit
    const record = main.state.proofs[0]!
    // A second document under the same key with other outputs: the hit names what it replayed, which no proof made.
    const conflicting = recover(reseal({
      ...hitOn(main.state, main.fresh),
      rows: hitOn(main.state, main.fresh).rows.map((row, i) => i === 0 ? { ...row, outputs: d("other-document") } : row)
    }))
    expect(conditions(conflicting, current)).toContain(`admissible_rows:${unit}:reused`)
    expect(sourceOf([record], main.state.trust, conflicting.rows[0]!)).toBeNull()
    // Two documents recorded for one key: the source found is only ever the one whose outputs match exactly.
    const twin = { ...record, id: d("twin"), proved: record.proved.map((p) => ({ ...p, outputs: d("twin-outputs") })) }
    expect(sourceOf([record, twin], main.state.trust, hitOn(main.state, main.fresh).rows[0]!)).toBe(record.id)
  })

  it("P26 a truncated content chunk is refused at decode and by the proof", () => {
    const truncated = main.fresh.rows[0]!.outputs.slice(0, 63)
    const proof = recover(reseal({
      ...main.fresh,
      rows: main.fresh.rows.map((row, i) => i === 0 ? { ...row, outputs: truncated } : row)
    }))
    expect(isStrict(ProofSchema, proof)).toBe(false)
    expect(conditions(proof, currentFor(main.state, "c1")!)).toContain(
      `outputs_inputs_agree:${proof.rows[0]!.unit}:outputs`
    )
    const evidence = Schema.is(ExecutionEvidence.Digest)
    expect(evidence(truncated)).toBe(false)
  })

  it("P26 a path absent when planned and present when run changes the observed inputs, and is refused", () => {
    const state = main.state
    const entry = state.spine.find((candidate) => candidate.oid === "c2")!
    const targets = entry.units.map((unit) => ({
      label: `//:${unit.id}`,
      rule: "Shell.Test",
      runStatus: "ran" as const,
      status: "passed_fresh" as const,
      fresh: true,
      key: d(["key", unit.id]),
      plannedKey: d(["key", unit.id]),
      inputs: d(["engine-inputs", unit.id]),
      outputs: d(["stored", unit.id]),
      witness: null,
      dependencies: [],
      durationMs: 1
    }))
    const evidence: ExecutionEvidence.ExecutionEvidence = {
      version: 1,
      session: "s",
      request: d("request"),
      verb: "ci",
      patterns: targets.map((target) => target.label),
      cold: false,
      ok: true,
      receipt: d("receipt"),
      targets,
      lookups: []
    }
    const changed = entry.units[1]!.id
    // The checkout holds a file the plan saw absent: that unit's observed inputs differ from its planned ones.
    const observed = new Map(entry.units.map((unit) => [unit.id, unit.id === changed ? d("now-present") : unit.inputs]))
    const proof = proofOf(evidence, {
      subject: subjectAt(state, entry),
      units: entry.units,
      required: [],
      issuer: HOST,
      issuedSeq: state.seq,
      fresh: false,
      observed,
      proofs: state.proofs
    })
    expect(conditions(proof, currentFor(state, "c2")!)).toContain(`outputs_inputs_agree:${changed}:inputs`)
  })

  it("P26 a stale co-build owner cannot answer or prove for the line", () => {
    const measuring = schedule(foldAll(line("acme"), commits.slice(0, 2), world))
    const fresh = proofFor(measuring.state, "c1")
    const reply = measureReply(measuring.state, fresh)
    expect(reduce(measuring.state, { ...reply, reply: { ...reply.reply, issuer: "old-owner" } }).facts).toEqual([
      "stale_reply:untrusted_issuer"
    ])
    const fenced = { ...measuring.state, epoch: measuring.state.epoch + 1 }
    expect(promote(fenced, fresh).refused).toContain("subject_matches:epoch")
    expect(promote(measuring.state, reseal({ ...fresh, issuer: "old-owner" })).refused).toContain(
      "issuer_authenticated:old-owner"
    )
  })

  it("P26 a suspect key is fenced before the next read, and the rest of the partition stays healthy", () => {
    const current = currentFor(main.state, "c2")!
    const suspect = main.fresh.rows[0]!.key
    const hit = hitOn(main.state, main.fresh)
    expect(conditions(hit, { ...current, taint: [suspect] })).toContain(`clean_attempts:${hit.rows[0]!.unit}`)
    const fresh = proofFor(main.state, "c2")
    expect(conditions(fresh, { ...current, taint: [suspect] }).filter((x) => !x.startsWith("clean_attempts"))).toEqual(
      []
    )
    expect(conditions(fresh, current)).toEqual([])
  })
})

describe("P26 trust: unavailable caches and non-hermetic checks", () => {
  it("P26 an unavailable cache generation runs nothing and writes nothing", async () => {
    let ran = 0
    const engine: BuildEngine = {
      discover: async () => ({ packageFiles: [], ignoreRepoDeclarations: true }),
      runWithEvidence: async () => {
        ran++
        return { evidence: {} }
      }
    }
    const writes: Array<string> = []
    const failure = await Effect.runPromise(Effect.flip(runSynthesized(engine, {
      checkout: temp("p26-checkout"),
      bundle: { digest: d("bundle"), path: "/nowhere/bundle", content: "" },
      targets: ["//:app"],
      cache: true,
      environment: {},
      quarantine: {
        ledger: {
          fenced: async () => false,
          quarantineKey: async (_scope, key) => void writes.push(key),
          quarantineGeneration: async (scope) => void writes.push(scope.generation)
        },
        scope: () => Promise.reject(new Error("cache unavailable"))
      }
    })))
    expect(failure.reason).toBe("unavailable")
    expect(ran).toBe(0)
    expect(writes).toEqual([])
  })

  it("P26 a non-hermetic required check blocks settlement of an otherwise complete proof", () => {
    const nonHermetic: World = {
      ...world,
      workflows: (commit) => [{
        origin: origin("test"),
        condition: "yes",
        conditionProof: null,
        units: world.units(commit).map((unit) => unit.id),
        equivalence: null,
        blocker: "non_hermetic"
      }]
    }
    const measuring = schedule(foldAll(line("acme"), commits.slice(0, 2), nonHermetic))
    const blocked = proofFor(measuring.state, "c1")
    expect(conditions(blocked, currentFor(measuring.state, "c1")!)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^no_blockers:.*:non_hermetic$/)])
    )
    expect(promote(measuring.state, blocked).state.safeHead).toBeNull()
  })

  it("P26 a cold proof is measured from its evidence, never claimed by the request", () => {
    const state = foldAll(line("acme"), commits.slice(0, 2), world)
    const entry = state.spine.find((candidate) => candidate.oid === "c1")!
    const target = (unit: string, reused: boolean) => ({
      label: `//:${unit}`,
      rule: "Shell.Test",
      runStatus: reused ? "hit" as const : "ran" as const,
      status: reused ? "reused" as const : "passed_fresh" as const,
      fresh: !reused,
      key: d(["key", unit]),
      plannedKey: d(["key", unit]),
      inputs: d(["inputs", unit]),
      outputs: d(["stored", unit]),
      witness: null,
      dependencies: [],
      durationMs: 1
    })
    const run = (
      cold: boolean,
      cacheReads: number | undefined,
      reused = false
    ): ExecutionEvidence.ExecutionEvidence => ({
      version: 1,
      session: "s",
      request: d("request"),
      verb: "ci",
      patterns: ["//:u0"],
      cold,
      ...(cacheReads === undefined ? {} : { cacheReads }),
      ok: true,
      receipt: d("receipt"),
      targets: entry.units.map((unit, i) => target(unit.id, reused && i === 0)),
      lookups: []
    })
    const freshOf = (evidence: ExecutionEvidence.ExecutionEvidence) =>
      proofOf(evidence, {
        subject: subjectAt(state, entry),
        units: entry.units,
        required: [],
        issuer: HOST,
        issuedSeq: 0,
        fresh: true,
        observed: new Map(),
        proofs: []
      }).fresh
    expect(measuredCold(run(true, 0))).toBe(true)
    expect(freshOf(run(true, 0))).toBe(true)
    // A run that did not count its reads, an engine that read its cache, or one that reused a result is never cold.
    expect(freshOf(run(true, undefined))).toBe(false)
    expect(freshOf(run(false, 0))).toBe(false)
    expect(freshOf(run(false, 3))).toBe(false)
    expect(freshOf(run(false, 0, true))).toBe(false)
    // A cold claim contradicted by counted reads never decodes at all.
    expect(Schema.is(ExecutionEvidence.ExecutionEvidence)(run(true, 2))).toBe(false)
    // A request that was not cold never yields a cold proof, whatever the engine measured.
    expect(
      proofOf(run(true, 0), {
        subject: subjectAt(state, entry),
        units: entry.units,
        required: [],
        issuer: HOST,
        issuedSeq: 0,
        fresh: false,
        observed: new Map(),
        proofs: []
      }).fresh
    ).toBe(false)
  })
})

describe("P26 trust: signed proofs and the line's key", () => {
  it("P26 a line's key is made once, kept private, and differs between lines", async () => {
    const stateDir = temp("p26-key")
    const key = await Effect.runPromise(signingKeyOf({ stateDir, issuer: HOST }))
    expect(key).toMatchObject({ issuer: HOST, keyId: expect.stringMatching(/^proof-key-[0-9a-f]{24}$/) })
    expect(key.secret).toMatch(/^[0-9a-f]{64}$/)
    const file = Path.join(stateDir, "keys", "proof-signing.json")
    expect(Fs.statSync(file).mode & 0o777).toBe(0o600)
    // Every later job of the line signs with the same key; concurrent makers agree on one.
    const again = await Effect.runPromise(Effect.all(
      Array.from({ length: 4 }, () => signingKeyOf({ stateDir, issuer: HOST })),
      { concurrency: "unbounded" }
    ))
    for (const same of again) expect(same).toEqual(key)
    const other = await Effect.runPromise(signingKeyOf({ stateDir: temp("p26-key-other"), issuer: HOST }))
    expect(other.secret).not.toBe(key.secret)
    // A corrupt key fails closed rather than minting a new one.
    Fs.writeFileSync(file, "{}")
    expect(await Effect.runPromise(Effect.flip(signingKeyOf({ stateDir, issuer: HOST })))).toMatch(/^signing_key:/)
  })

  it("P26 a forged signed proof is denied even as the line's first, and the secret appears nowhere", async () => {
    const key = await Effect.runPromise(signingKeyOf({ stateDir: temp("p26-sign"), issuer: HOST }))
    const signing = signingOf(key)
    const measuring = schedule(foldAll(line("acme"), commits.slice(0, 2), world))
    const current = { ...currentFor(measuring.state, "c1")!, signing }
    const { id: _id, ...body } = proofFor(measuring.state, "c1")
    const signed = sign(body, key)
    expect(conditions(signed, current)).toEqual([])
    expect(JSON.stringify(signed)).not.toContain(key.secret)
    const forge = (edit: (row: Result) => Result) =>
      recover(reseal({ ...signed, rows: signed.rows.map((row, i) => i === 0 ? edit(row) : row) }))
    for (
      const forged of [
        forge((row) => ({ ...row, key: d("forged-key") })),
        forge((row) => ({ ...row, outputs: d("forged-outputs") })),
        reseal({ ...signed, fresh: false })
      ]
    ) {
      expect(forged.id).toBe(proofId(forged))
      expect(verify(forged, signing)).toBe("invalid_signature")
      expect(conditions(forged, current)).toContain("issuer_authenticated:invalid_signature")
    }
    const other = await Effect.runPromise(signingKeyOf({ stateDir: temp("p26-sign-other"), issuer: HOST }))
    expect(verify(sign(body, other), signing)).toBe("unknown_key")
    expect(verify(sign(body, { ...other, keyId: key.keyId }), signing)).toBe("invalid_signature")
    expect(conditions(proofFor(measuring.state, "c1"), current)).toEqual(["issuer_authenticated:missing_signature"])
    // The signed proof travels through the reducer's admission like any other reply.
    const admitted = reduce(measuring.state, {
      tag: "Observed",
      reply: answer(measuring.state.verifying!.key, measuring.state.verifying!.subject, HOST, signed)
    })
    expect(admitted.facts).toEqual(["promoted:c1"])
  })
})
