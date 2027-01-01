import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import * as Cause from "../src/CauseReceipt.ts"

const receipt = (outputRef: string, journalSeq: number) => ({
  outputRef,
  runId: `run-${journalSeq}`,
  nodeId: "plan/build",
  attempt: 1,
  journalSeq,
  planRef: { page: "demo", blockId: "build", rev: `r${journalSeq}` },
  promptHash: `intent-${journalSeq}`
})

const refs = ["out/2", "out/10"]
const subjects = ["ada", "lin", "guest"]
type Write = { readonly receipt: Cause.CauseReceipt; readonly owner: string | undefined }

// Every history of zero to four writes, with a distinct revision at each position.
function* histories(prefix: ReadonlyArray<Write> = []): Generator<ReadonlyArray<Write>> {
  yield prefix
  if (prefix.length === 4) return
  for (const ref of refs) {
    for (const owner of [undefined, "ada", "lin"]) {
      yield* histories([...prefix, { receipt: receipt(ref, prefix.length + 1), owner }])
    }
  }
}

describe("cause ledger", () => {
  it("keeps the first receipt and owner of each reference across all ordered histories up to four writes", () => {
    let checked = 0
    for (const history of histories()) {
      const ledger = Cause.ledger()
      for (const write of structuredClone(history)) ledger.record(write.receipt, write.owner)

      // Read the original journal from the beginning for each reference, without replaying updates.
      const expected: Array<Cause.CauseReceipt> = []
      const trace = history.map(({ receipt, owner }) => `${receipt.outputRef}:${owner ?? "public"}`).join(", ")
      for (const ref of refs) {
        const first = history.find((write) => write.receipt.outputRef === ref)
        if (first) expected.push(first.receipt)
        for (const subject of subjects) {
          const answer = first === undefined
            ? { _tag: "Missing" }
            : first.owner === undefined || first.owner === subject
            ? { _tag: "Found", receipt: first.receipt }
            : { _tag: "Private" }
          expect(ledger.lookup(ref, subject), `[${trace}] ${subject} reads ${ref}`).toStrictEqual(answer)
        }
      }
      expect(ledger.receipts(), trace).toStrictEqual(expected.sort((a, b) => a.journalSeq - b.journalSeq))
      checked++
    }
    expect(checked).toBe(1_555)
  })

  it("pins a mutable plan revision at record time and detaches earlier snapshots", () => {
    const ledger = Cause.ledger()
    const input = receipt("out/build", 9)
    ledger.record(input)
    const before = ledger.receipts()
    input.runId = "run-10"
    input.promptHash = "intent-10"
    input.planRef.rev = "r10"
    ledger.record({ ...input, outputRef: "out/next", journalSeq: 10 })

    expect(before).toStrictEqual([receipt("out/build", 9)])
    expect(Object.isFrozen(before[0])).toBe(true)
    expect(Object.isFrozen(before[0]?.planRef)).toBe(true)
    expect(ledger.receipts()).toStrictEqual([receipt("out/build", 9), receipt("out/next", 10)])
    expect(ledger.lookup("out/build", "guest")).toStrictEqual({ _tag: "Found", receipt: receipt("out/build", 9) })
  })

  it("restores plan, direct and system receipts by reference from canonical JSON", () => {
    const original: Array<Cause.CauseReceipt> = [
      receipt("out/plan", 1),
      { ...receipt("out/direct", 2), planRef: { origin: "direct" } },
      { ...receipt("out/system", 3), planRef: { origin: "system" } }
    ]
    const decode = Schema.decodeUnknownSync(Schema.Array(Cause.CauseReceipt))
    const entries = decode(JSON.parse(Cause.canonical(original)))
    const restored = Cause.ledger()
    for (const entry of [...entries].reverse()) restored.record(entry)
    expect(restored.receipts()).toHaveLength(original.length)
    expect(restored.receipts()).toStrictEqual(original)
    for (const entry of original) {
      expect(restored.lookup(entry.outputRef, "guest")).toStrictEqual({ _tag: "Found", receipt: entry })
    }
  })

  it("rejects incomplete provenance and fractional journal positions or attempts on decode", () => {
    const decode = Schema.decodeUnknownResult(Cause.CauseReceipt)
    const valid = receipt("out/plan", 1)
    for (
      const change of [
        { outputRef: "" },
        { attempt: 1.5 },
        { journalSeq: 1.5 },
        { planRef: { page: "demo", blockId: "build" } },
        { planRef: { origin: "other" } }
      ]
    ) {
      expect(decode({ ...valid, ...change })._tag, JSON.stringify(change)).toBe("Failure")
    }
  })

  it("lists restored receipts in journal order even when the newest arrived first", () => {
    const ledger = Cause.ledger()
    ledger.record(receipt("out/new", 2))
    ledger.record(receipt("out/old", 1))
    expect(ledger.receipts().map((entry) => entry.journalSeq)).toStrictEqual([1, 2])
  })

  it("orders numeric positions stably without changing the first receipt or its owner", () => {
    const ledger = Cause.ledger()
    const first = receipt("out/z", 2)
    const second = receipt("out/a", 2)
    const newest = receipt("out/new", 10)
    const oldest = receipt("out/old", 1)
    ledger.record(first)
    ledger.record(newest, "ada")
    ledger.record(oldest)
    ledger.record(second)
    ledger.record(receipt("out/new", 0), "lin")

    expect(ledger.receipts()).toStrictEqual([oldest, first, second, newest])
    expect(ledger.lookup("out/new", "ada")).toStrictEqual({ _tag: "Found", receipt: newest })
    expect(ledger.lookup("out/new", "lin")).toStrictEqual({ _tag: "Private" })
  })
})

describe("canonical JSON", () => {
  it("orders keys recursively while preserving array positions and scalar types", () => {
    // All insertion orders of all subsets of {a, z} with these five possible values per key.
    const leaves = [null, false, true, 0, "é\n\""]
    const records: Array<Cause.Json> = [{}]
    for (const a of leaves) {
      records.push({ a }, { z: a })
      for (const z of leaves) records.push({ a, z }, { z, a })
    }
    expect(records).toHaveLength(61)
    for (const left of records) {
      for (const right of records) {
        const value = { z: [left, right], "a\n\"": { "2": right, "10": left } }
        // A native property list specifies the wire order even for integer-like keys.
        expect(Cause.canonical(value)).toBe(JSON.stringify(value, ["10", "2", "a", "a\n\"", "z"]))
      }
    }
  })

  it("matches an independent UTF-8 intent fingerprint with unsorted nested keys", async () => {
    const payload = { title: "雪 / café", steps: ["build", "test"], options: { verbose: false, jobs: 2 } }
    // Independently computed with Python json.dumps(sort_keys=True, ensure_ascii=False,
    // separators=(",", ":")) and hashlib.sha256 over the UTF-8 operation/payload envelope.
    const expected = "30e7d5f9e2284876433374e21eea63e4949e518c830be08b2c92b93b28bdeb26"
    expect(await Effect.runPromise(Cause.promptHash("plan/build", payload))).toBe(expected)
  })
})
