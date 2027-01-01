import { describe, expect, it } from "vitest"
import {
  complete,
  constantTimeEqual,
  coverageOf,
  type Current,
  currentFor,
  denials,
  EMPTY_OUTPUTS,
  hmacSha256Hex,
  isStrict,
  promote,
  type Proof,
  Proof as ProofSchema,
  PROOF_CONDITIONS,
  proofId,
  type ProofSigning,
  recordOf,
  type Result,
  revokeTransitive,
  sha256Hex,
  sign,
  type SigningKey,
  type State,
  State as StateSchema,
  verify
} from "../../src/chain/index.ts"
import {
  commitAt,
  d,
  foldAll,
  HOST,
  line,
  measureReply,
  proofFor,
  reduce,
  reseal,
  schedule,
  simpleWorld
} from "./harness.ts"

const world = simpleWorld(12)
const state: State = foldAll(line(), [commitAt(0), commitAt(1)], world)
const current: Current = currentFor(state, "c1")!
const good = proofFor(state, "c1")

const rows = (edit: (rows: Array<Result>) => Array<Result>) => reseal({ ...good, rows: edit([...good.rows]) })
const withRows = (proof: Proof) => reseal({ ...proof, receipt: { ...proof.receipt, units: proof.rows.length } })
const recover = (proof: Proof): Proof => reseal({ ...proof, coverage: coverageOf(proof.rows) })
const source = recordOf(good)
const reuse = (row: Result, from: Proof = good): Result => {
  const proved = from.rows.find((x) => x.unit === row.unit)!
  return { ...row, status: "reused", key: proved.key, outputs: proved.outputs, sourceProof: from.id, tries: ["pass"] }
}

describe("P16 complete(p, current): sixteen conditions", () => {
  it("names exactly sixteen conditions", () => {
    expect(PROOF_CONDITIONS).toHaveLength(16)
    expect(new Set(PROOF_CONDITIONS).size).toBe(16)
  })

  it("accepts a fresh proof of a 12-unit plan that proves all of Q(C)", () => {
    expect(good.rows).toHaveLength(12)
    expect(denials(good, current)).toEqual([])
    expect(complete(good, current)).toBe(true)
  })

  const mutations: ReadonlyArray<readonly [string, () => { proof: Proof; current?: Current }, string]> = [
    ["missing label", () => ({ proof: reseal({ ...good, required: [] }) }), "required_covered"],
    [
      "duplicate label",
      () => ({ proof: reseal({ ...good, required: [...good.required, good.required[0]!] }) }),
      "required_covered"
    ],
    ["extra label", () => ({ proof: reseal({ ...good, required: [...good.required, d("x")] }) }), "required_covered"],
    ["missing shard", () => ({ proof: recover(withRows(rows((r) => r.slice(1)))) }), "one_row_per_unit"],
    [
      "bad status",
      () => ({ proof: recover(rows((r) => r.map((x, i) => i === 0 ? { ...x, status: "skipped" } : x))) }),
      "admissible_rows"
    ],
    ["stale tree", () => ({ proof: reseal({ ...good, subject: { ...good.subject, tree: "t0" } }) }), "subject_matches"],
    ["old epoch", () => ({ proof: reseal({ ...good, subject: { ...good.subject, epoch: 7 } }) }), "subject_matches"],
    ["empty required set", () => ({
      proof: reseal({ ...good, required: [] }),
      current: { ...current, obligations: [] }
    }), "required_nonempty"],
    ["nonzero exit", () => ({ proof: reseal({ ...good, processExit: 1 }) }), "receipt_ok_exit_zero"],
    [
      "mismatched count",
      () => ({ proof: reseal({ ...good, receipt: { ...good.receipt, units: 11 } }) }),
      "counts_agree"
    ],
    [
      "changed env",
      () => ({ proof: reseal({ ...good, subject: { ...good.subject, env: d("other-env") } }) }),
      "subject_matches"
    ],
    [
      "invalid output",
      () => ({ proof: recover(rows((r) => r.map((x, i) => i === 2 ? { ...x, outputs: "garbage-outputs" } : x))) }),
      "outputs_inputs_agree"
    ],
    [
      "stale inputs",
      () => ({ proof: recover(rows((r) => r.map((x, i) => i === 2 ? { ...x, inputs: d("another-tree") } : x))) }),
      "outputs_inputs_agree"
    ],
    ["open trap", () => ({ proof: good, current: { ...current, openTraps: ["assumption-1"] } }), "no_open_traps"],
    [
      "known red",
      () => ({
        proof: recover(rows((r) => r.map((x, i) => i === 3 ? { ...x, status: "failed", tries: ["fail"] } : x)))
      }),
      "admissible_rows"
    ],
    [
      "flaky attempts",
      () => ({ proof: rows((r) => r.map((x, i) => i === 4 ? { ...x, tries: ["fail", "pass"] } : x)) }),
      "clean_attempts"
    ],
    ["unproved hit", () => ({
      proof: recover(reseal({
        ...good,
        fresh: false,
        rows: good.rows.map((x, i) => i === 5 ? { ...x, status: "reused", sourceProof: d("nowhere") } : x)
      }))
    }), "admissible_rows"]
  ]

  it.each(mutations)("denies %s even though receipt.ok is true", (_name, mutate, condition) => {
    const { current: against = current, proof } = mutate()
    expect(proof.receipt.ok).toBe(true)
    const found = denials(proof, against)
    expect(found.map((x) => x.condition)).toContain(condition)
    expect(complete(proof, against)).toBe(false)
  })

  it("denies the remaining conditions individually", () => {
    const check = (proof: Proof, against: Current, condition: string) =>
      expect(denials(proof, against).map((x) => x.condition)).toContain(condition)
    check(reseal({ ...good, issuer: "mallory" }), current, "issuer_authenticated")
    check(
      good,
      { ...current, obligations: current.obligations.map((o) => ({ ...o, blocker: "missing_tool" })) },
      "no_blockers"
    )
    check(
      good,
      { ...current, obligations: current.obligations.map((o) => ({ ...o, condition: "unknown" })) },
      "no_unknown_conditions"
    )
    check(good, { ...current, units: current.units.slice(1) }, "required_covered")
    check(recover(rows((r) => [...r, { ...r[0]!, unit: "ghost" }])), current, "one_row_per_unit")
    check(recover(rows((r) => [...r, r[0]!])), current, "one_row_per_unit")
    check(reseal({ ...good, coverage: d("lie") }), current, "counts_agree")
    check(
      recover(rows((r) => r.map((x, i) => i === 0 ? { ...x, key: "not-a-key" } : x))),
      current,
      "outputs_inputs_agree"
    )
    check(reseal({ ...good, receipt: { ...good.receipt, ok: false } }), current, "receipt_ok_exit_zero")
    check(recover(rows((r) => r.map((x, i) => i === 0 ? { ...x, exit: 2 } : x))), current, "receipt_ok_exit_zero")
    check(recover(rows((r) => r.map((x, i) => i === 0 ? { ...x, status: "cancelled" } : x))), current, "clean_attempts")
    check(rows((r) => r.map((x, i) => i === 0 ? { ...x, tries: [] } : x)), current, "clean_attempts")
    check(good, { ...current, taint: [good.rows[0]!.key] }, "clean_attempts")
    check(good, { ...current, revoked: [good.id] }, "no_revoked_evidence")
    const reused = recover(rows((r) => r.map((x, i) => i === 0 ? reuse(x) : x)))
    check(reused, { ...current, admissible: [source], revoked: [source.id] }, "no_revoked_evidence")
    check(reused, { ...current, admissible: [source], revoked: [source.id] }, "admissible_rows")
    check(reused, { ...current, admissible: [source] }, "fresh_means_fresh")
    check({ ...good, id: d("forged") }, current, "content_addressed")
  })

  it("accepts a justified hit whose source proved the same unit under the same key and outputs", () => {
    const hit = recover(reseal({ ...good, fresh: false, rows: good.rows.map((x, i) => i === 0 ? reuse(x) : x) }))
    expect(denials(hit, { ...current, admissible: [source] })).toEqual([])
  })

  it("denies a hit whose source recorded other inputs for the unit, even with the same key and outputs", () => {
    const hit = recover(reseal({ ...good, fresh: false, rows: good.rows.map((x, i) => i === 0 ? reuse(x) : x) }))
    const unit = good.rows[0]!.unit
    const drifted = {
      ...source,
      proved: source.proved.map((proved) =>
        proved.unit === unit ? { ...proved, inputs: d(["other-inputs", unit]) } : proved
      )
    }
    expect(denials(hit, { ...current, admissible: [drifted] }).map((x) => `${x.condition}:${x.detail}`)).toEqual([
      `admissible_rows:${unit}:reused`
    ])
  })

  describe("forged-proof negative controls: re-sealed forgeries are denied", () => {
    // Each forgery rewrites rows, then recomputes coverage and the content id, so only the attestation checks remain.
    const forge = (edit: (row: Result, index: number) => Result): Proof =>
      recover(reseal({ ...good, rows: good.rows.map(edit) }))
    const conditions = (proof: Proof, against: Current = current) =>
      denials(proof, against).map((x) => `${x.condition}:${x.detail}`)

    it("denies garbage keys and outputs on every row", () => {
      const forged = forge((row) => ({ ...row, key: "key-from-a-different-tree", outputs: "garbage-outputs" }))
      const found = conditions(forged)
      for (const row of good.rows) {
        expect(found).toContain(`outputs_inputs_agree:${row.unit}:key`)
        expect(found).toContain(`outputs_inputs_agree:${row.unit}:outputs`)
      }
      expect(complete(forged, current)).toBe(false)
    })

    it("denies well-formed keys and outputs from a build over another tree", () => {
      const forged = forge((row) => ({
        ...row,
        inputs: d(["other-tree", row.unit]),
        key: d(["key-from-a-different-tree", row.unit]),
        outputs: d(["garbage-outputs", row.unit])
      }))
      const found = conditions(forged)
      for (const row of good.rows) expect(found).toContain(`outputs_inputs_agree:${row.unit}:inputs`)
    })

    it("denies re-keyed rows once the same basis was proved under other keys", () => {
      const forged = forge((row) => ({ ...row, key: d(["forged-key", row.unit]), outputs: d(["forged", row.unit]) }))
      const found = conditions(forged, { ...current, admissible: [source] })
      for (const row of good.rows) expect(found).toContain(`outputs_inputs_agree:${row.unit}:key_drift`)
    })

    it("denies one key answering two units", () => {
      const forged = forge((row) => ({ ...row, key: good.rows[0]!.key }))
      expect(conditions(forged)).toContain(`outputs_inputs_agree:${good.rows[1]!.unit}:key_collision`)
    })

    it("denies a hit its source never proved, replayed nothing, or took flaky attempts", () => {
      const against = { ...current, admissible: [source] }
      const unit = good.rows[0]!.unit
      const other = forge((row, i) => i === 0 ? { ...reuse(row), key: d("never-proved") } : row)
      expect(conditions({ ...other, fresh: false }, against)).toContain(`admissible_rows:${unit}:reused`)
      const moved = forge((row, i) => i === 0 ? { ...reuse(row), unit: good.rows[1]!.unit } : row)
      expect(conditions(moved, against)).toContain(`admissible_rows:${good.rows[1]!.unit}:reused`)
      const empty = forge((row, i) => i === 0 ? { ...reuse(row), outputs: EMPTY_OUTPUTS } : row)
      expect(conditions(empty, against)).toContain(`outputs_inputs_agree:${unit}:outputs`)
      const flaky = forge((row, i) => i === 0 ? { ...reuse(row), tries: ["fail", "pass"] } : row)
      expect(conditions(flaky, against)).toContain(`clean_attempts:${unit}`)
      const foreign = { ...source, trust: d("other-trust") }
      const hit = forge((row, i) => i === 0 ? reuse(row) : row)
      expect(conditions(hit, { ...current, admissible: [foreign] })).toContain(`admissible_rows:${unit}:reused`)
    })
  })

  it("rejects an undeclared proof field at decode", () => {
    expect(isStrict(ProofSchema, good)).toBe(true)
    expect(isStrict(ProofSchema, { ...good, complete: true })).toBe(false)
  })
})

describe("P16 promotion through the reducer", () => {
  it("promotes a positive fresh control once and a justified-hit control once", () => {
    const first = schedule(state)
    expect(first.requests[0]!.demand).toMatchObject({ kind: "measure", fresh: false })
    const promoted = reduce(first.state, measureReply(first.state, good))
    expect(promoted.facts).toEqual(["promoted:c1"])
    expect(promoted.state.safeHead).toMatchObject({ oid: "c1", proof: good.id })
    // A second delivery of the same reply is stale: at most one promotion.
    expect(reduce(promoted.state, measureReply(first.state, good)).facts).toEqual(["stale_reply:unknown_key"])

    const next = foldAll(promoted.state, [commitAt(2)], world)
    const measuring = schedule(next)
    const hit = proofFor(measuring.state, "c2", (r) => r.map((x, i) => i === 0 ? reuse(x) : x), { fresh: false })
    const again = reduce(measuring.state, measureReply(measuring.state, hit))
    expect(again.facts).toEqual(["promoted:c2"])
    expect(again.state.proofs.map((p) => p.oid)).toEqual(["c1", "c2"])
    expect(again.state.proofs[1]!.sources).toEqual([good.id])
  })

  it("denies a corrupted proof without moving safeHead, and refuses backward or locked promotion", () => {
    const measuring = schedule(state)
    const bad = reseal({ ...good, processExit: 3 })
    const denied = reduce(measuring.state, measureReply(measuring.state, bad))
    expect(denied.state.safeHead).toBeNull()
    expect(denied.facts).toEqual(["denied:receipt_ok_exit_zero:processExit:3"])
    expect(denied.state.verifying).toBeNull()
    const invalid = reduce(measuring.state, {
      ...measureReply(measuring.state, good),
      reply: { ...measureReply(measuring.state, good).reply, payload: {}, value: d({}) }
    })
    expect(invalid.facts).toEqual(["invalid_reply:measure"])
    const forged = reduce(measuring.state, {
      ...measureReply(measuring.state, good),
      reply: { ...measureReply(measuring.state, good).reply, issuer: "mallory" }
    })
    expect(forged.facts).toEqual(["stale_reply:untrusted_issuer"])

    const ahead = promote(state, good).state
    expect(promote(ahead, proofFor(ahead, "c0")).refused).toContain("not_forward")
    expect(promote(ahead, good).refused).toContain("not_forward")
    // A same-oid repair re-proves the safe head's own commit under a newer epoch; an older commit stays behind.
    const fenced = { ...ahead, epoch: ahead.epoch + 1 }
    expect(promote(fenced, proofFor(fenced, "c1")).refused).toEqual([])
    expect(promote(fenced, proofFor(fenced, "c0")).refused).toContain("not_forward")
    const lock = {
      id: "l",
      owner: "o",
      fence: 1,
      expected: "c1",
      epoch: 0,
      baseProof: null,
      generation: 2,
      lease: "x",
      incident: "i"
    }
    expect(promote({ ...state, headLock: lock }, good).refused).toContain("locked")
    expect(promote(state, reseal({ ...good, subject: { ...good.subject, oid: "zz" } })).refused).toContain("off_line")
    expect(schedule(ahead).requests).toEqual([])
    expect(schedule({ ...state, unsafeHead: null }).requests).toEqual([])
  })

  it("revokes transitively through reused evidence and quarantined keys", () => {
    const record = (id: string, sources: Array<string>, keys: Array<string>) => ({
      id,
      oid: `c${id.slice(1)}`,
      epoch: 0,
      trust: "t",
      basis: "b",
      sources,
      keys,
      proved: []
    })
    const proofs = [
      record("p1", [], []),
      record("p2", ["p1"], []),
      record("p3", ["p2"], []),
      record("p4", [], ["k"]),
      record("p5", [], [])
    ]
    expect(revokeTransitive(proofs, ["p1"], [])).toEqual(["p1", "p2", "p3"])
    expect(revokeTransitive(proofs, [], ["k"])).toEqual(["p4"])
    expect(revokeTransitive(proofs, [], [])).toEqual([])
    expect(HOST).toBe("host")
  })

  it("records every passing key, so quarantining a freshly produced key revokes the proof that produced it", () => {
    expect(source.keys).toEqual(good.rows.map((row) => row.key).sort())
    expect(source.proved).toHaveLength(good.rows.length)
    expect(revokeTransitive([source], [], [good.rows[3]!.key])).toEqual([good.id])
    const red = recordOf(recover(rows((r) => r.map((x, i) => i === 0 ? { ...x, status: "failed" } : x))))
    expect(red.keys).not.toContain(good.rows[0]!.key)
  })
})

describe("P16 signing primitives are pure RFC 4231 HMAC-SHA256", () => {
  const bytes = (length: number, value: number) => new Uint8Array(length).fill(value)
  it.each(
    [
      ["short key", bytes(20, 0x0b), "Hi There", "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"],
      [
        "text key",
        "Jefe",
        "what do ya want for nothing?",
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
      ],
      [
        "key longer than a block",
        bytes(131, 0xaa),
        "Test Using Larger Than Block-Size Key - Hash Key First",
        "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
      ]
    ] as const
  )("matches the %s vector", (_name, key, message, expected) => {
    expect(hmacSha256Hex(key, message)).toBe(expected)
  })

  it("hashes text and bytes alike and compares in full", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    expect(sha256Hex(new Uint8Array([0x61, 0x62, 0x63]))).toBe(sha256Hex("abc"))
    expect(hmacSha256Hex("k", new Uint8Array([0x6d]))).toBe(hmacSha256Hex("k", "m"))
    expect(constantTimeEqual("abc", "abc")).toBe(true)
    expect(constantTimeEqual("abc", "abd")).toBe(false)
    expect(constantTimeEqual("abc", "ab")).toBe(false)
    expect(constantTimeEqual("", "")).toBe(true)
  })
})

describe("P16 signed proofs: the issuer's key authenticates every proof", () => {
  const key: SigningKey = { issuer: HOST, keyId: "line-key-1", secret: "a".repeat(64) }
  const signing: ProofSigning = { required: true, keys: [key] }
  const { id: _id, ...body } = good
  const signed = sign(body, key)
  const first = schedule(state)
  const reasons = (proof: Proof, policy: ProofSigning | undefined = signing) =>
    denials(proof, { ...current, signing: policy }).map((x) => `${x.condition}:${x.detail}`)

  it("signs the content id with HMAC-SHA256 and binds the key id into it", () => {
    expect(signed.issuerKeyId).toBe(key.keyId)
    expect(signed.id).toBe(proofId(signed))
    expect(signed.id).not.toBe(good.id)
    expect(signed.signature).toBe(hmacSha256Hex(key.secret, signed.id))
    expect(isStrict(ProofSchema, signed)).toBe(true)
    expect(isStrict(ProofSchema, { ...signed, signature: "not-hex" })).toBe(false)
  })

  it("promotes a valid signed proof as the line's first proof", () => {
    expect(verify(signed, signing)).toBeNull()
    expect(reasons(signed)).toEqual([])
    expect(complete(signed, { ...current, signing })).toBe(true)
    const promoted = reduce(first.state, measureReply(first.state, signed))
    expect(promoted.facts).toEqual(["promoted:c1"])
    expect(promoted.state.safeHead).toMatchObject({ oid: "c1", proof: signed.id })
  })

  it("denies a re-sealed forgery that swaps keys or outputs under the original signature", () => {
    const forge = (edit: (row: Result) => Result): Proof =>
      recover(reseal({ ...signed, rows: signed.rows.map((row, i) => i === 0 ? edit(row) : row) }))
    const swappedKey = forge((row) => ({ ...row, key: d(["forged-key", row.unit]) }))
    const swappedOutputs = forge((row) => ({ ...row, outputs: d(["forged-outputs", row.unit]) }))
    for (const forged of [swappedKey, swappedOutputs]) {
      // The forgery is content-addressed and otherwise complete: only the signature gives it away.
      expect(forged.id).toBe(proofId(forged))
      expect(forged.signature).toBe(signed.signature)
      expect(verify(forged, signing)).toBe("invalid_signature")
      expect(reasons(forged)).toEqual(["issuer_authenticated:invalid_signature"])
    }
    // Re-signing with a guessed secret, or under a key the issuer does not hold, is refused as well.
    expect(verify(sign(body, { ...key, secret: "b".repeat(64) }), signing)).toBe("invalid_signature")
    expect(verify(sign(body, { ...key, keyId: "other-key" }), signing)).toBe("unknown_key")
    expect(verify(reseal({ ...signed, issuer: "mallory" }), signing)).toBe("unknown_key")
    // A swapped signature from another valid proof is refused too.
    const other = sign({ ...body, issuedSeq: body.issuedSeq + 1 }, key)
    expect(verify({ ...signed, signature: other.signature! }, signing)).toBe("invalid_signature")
  })

  it("fails closed on a proof with no signature when the issuer must sign", () => {
    expect(verify(good, signing)).toBe("missing_signature")
    expect(reasons(good)).toEqual(["issuer_authenticated:missing_signature"])
    const { signature: _signature, ...stripped } = signed
    expect(verify(stripped, signing)).toBe("missing_signature")
    const { issuerKeyId: _keyId, ...keyless } = signed
    // A half-signed proof never passes, even where signing is optional.
    expect(verify(keyless, { ...signing, required: false })).toBe("missing_signature")
    expect(verify(good, { ...signing, required: false })).toBeNull()
    expect(verify(good, { required: true, keys: [] })).toBe("missing_signature")
  })

  it("keeps unsigned proofs valid on a line with no signing policy", () => {
    expect(verify(good, undefined)).toBeNull()
    expect(verify(signed, undefined)).toBeNull()
    expect(denials(good, current)).toEqual([])
    expect(proofId(good)).toBe(good.id)
  })
})

describe("P16 the reducer verifies signatures before the safe head moves", () => {
  const key: SigningKey = { issuer: HOST, keyId: "line-key-1", secret: "a".repeat(64) }
  const signingLine = foldAll(
    line("acme", { signing: { required: true, keys: [{ issuer: HOST, keyId: key.keyId }] } }),
    [commitAt(0), commitAt(1)],
    world
  )
  const first = schedule(signingLine)
  const unsigned = proofFor(first.state, "c1")
  const { id: _id, ...body } = unsigned
  const signed = sign(body, key)
  const refusedBy = (proof: Proof, keyring: ReadonlyArray<SigningKey> = [key]) => {
    const step = reduce(first.state, measureReply(first.state, proof), keyring)
    expect(first.state.safeHead).toBeNull()
    expect(step.state.safeHead).toBeNull()
    expect(step.state.anchors).toEqual([])
    expect(step.state.proofs).toEqual([])
    expect(step.state.incident).toBeNull()
    return step.facts
  }

  it("records the policy by key id, never the secret, and keeps it through a strict round trip", () => {
    expect(signingLine.signing).toEqual({ required: true, keys: [{ issuer: HOST, keyId: key.keyId }] })
    expect(JSON.stringify(signingLine)).not.toContain(key.secret)
    expect(isStrict(StateSchema, JSON.parse(JSON.stringify(signingLine)))).toBe(true)
    expect(isStrict(StateSchema, { ...signingLine, signing: { required: true, keys: [{ issuer: HOST }] } })).toBe(false)
    expect(line()).not.toHaveProperty("signing")
  })

  it("promotes the line's first proof only when its signature verifies under the keyring", () => {
    const promoted = reduce(first.state, measureReply(first.state, signed), [key])
    expect(promoted.facts).toEqual(["promoted:c1"])
    expect(promoted.state.safeHead).toMatchObject({ oid: "c1", proof: signed.id })
    expect(currentFor(first.state, "c1", [key])?.signing).toEqual({ required: true, keys: [key] })
  })

  it("refuses a forged first proof without moving the safe head", () => {
    expect(refusedBy(unsigned)).toEqual(["denied:issuer_authenticated:missing_signature"])
    const forged = recover({
      ...signed,
      rows: signed.rows.map((row, i) => i === 0 ? { ...row, key: d("forged") } : row)
    })
    expect(forged.signature).toBe(signed.signature)
    expect(refusedBy(forged)).toEqual(["denied:issuer_authenticated:invalid_signature"])
    expect(refusedBy(sign(body, { ...key, secret: "b".repeat(64) }))).toEqual([
      "denied:issuer_authenticated:invalid_signature"
    ])
  })

  it("refuses a red forgery without opening a repair, so a forged failure cannot blame a commit", () => {
    const red = reseal({
      ...signed,
      rows: signed.rows.map((row, i) => i === 0 ? { ...row, status: "failed", tries: ["fail"], failure: d("f") } : row)
    })
    const facts = refusedBy(red)
    expect(facts.some((fact) => fact.startsWith("denied:issuer_authenticated:invalid_signature"))).toBe(true)
    expect(facts.some((fact) => fact.startsWith("incident:"))).toBe(false)
  })

  it("fails closed without the keyring, or with a key the line does not name", () => {
    expect(refusedBy(signed, [])).toEqual(["denied:issuer_authenticated:unknown_key"])
    const stranger: SigningKey = { ...key, keyId: "stranger" }
    expect(refusedBy(sign(body, stranger), [key, stranger])).toEqual(["denied:issuer_authenticated:unknown_key"])
    expect(currentFor(first.state, "c1", [stranger])?.signing).toEqual({ required: true, keys: [] })
    expect(promote(first.state, signed).refused).toEqual(["issuer_authenticated:unknown_key"])
    expect(promote(first.state, signed, [key]).refused).toEqual([])
  })

  it("leaves a line with no policy unchecked, the keyring notwithstanding", () => {
    const open = schedule(state)
    const plain = reduce(open.state, measureReply(open.state, good), [key])
    expect(plain.facts).toEqual(["promoted:c1"])
    expect(currentFor(open.state, "c1", [key])).not.toHaveProperty("signing")
  })
})
