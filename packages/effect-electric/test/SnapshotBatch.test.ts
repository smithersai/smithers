import { expect, test } from "vitest"
import { rowsIn } from "../src/internal/Batch.ts"

const metadata = { xmin: "0", xmax: "18446744073709551615", xip_list: ["1", "9007199254740993"] }
const insert = { key: "a", value: { id: "a", title: "雪" }, headers: { operation: "insert", tags: ["a"] } }
const update = {
  key: "a",
  value: { title: "春" },
  headers: { operation: "update", removed_tags: ["a"], active_conditions: [false, true] }
}

// Classify the fixtures independently of their wire fields. A repeated key still counts once per change.
const alphabet = [
  { kind: "row", wire: insert },
  { kind: "row", wire: update },
  { kind: "row", wire: { key: "a", value: { id: "a" }, headers: { operation: "delete" } } },
  { kind: "log-only", wire: { headers: { control: "subset-end" } } },
  { kind: "log-only", wire: { headers: { event: "move-in", patterns: [{ pos: 0, value: "a" }] } } },
  { kind: "invalid", wire: { ...insert, headers: { ...insert.headers, tags: ["a", null] } } },
  { kind: "invalid", wire: { ...update, headers: { ...update.headers, removed_tags: ["a", 1] } } },
  { kind: "invalid", wire: { ...update, headers: { ...update.headers, active_conditions: [false, 1] } } }
] as const

test("log batches count changes, while progressive snapshots must consist entirely of changes", () => {
  // All 1 + 8 + 64 + 512 ordered sequences of length zero through three, including repetitions.
  const check = (word: ReadonlyArray<(typeof alphabet)[number]>) => {
    const data = word.map((symbol) => symbol.wire)
    const rows = word.filter((symbol) => symbol.kind === "row").length
    const invalid = word.some((symbol) => symbol.kind === "invalid")
    const log = JSON.stringify(data)
    const snapshot = JSON.stringify({ metadata, data })
    expect(rowsIn(log), log).toBe(invalid ? undefined : rows)
    expect(rowsIn(snapshot, true), snapshot).toBe(rows === word.length ? rows : undefined)
    if (word.length < 3) {
      for (const symbol of alphabet) check([...word, symbol])
    }
  }
  check([])
})

test("snapshot marks allow natural numbers and decimal strings, while transaction IDs require decimal strings", () => {
  const count = (fields: object) => {
    const text = JSON.stringify({ metadata: fields, data: [insert, update] })
    return rowsIn(new TextEncoder().encode(text).buffer, true)
  }
  for (const mark of [undefined, 0, 1, "0", "18446744073709551615"]) {
    expect(count({ ...metadata, snapshot_mark: mark }), String(mark)).toBe(2)
  }
  for (const mark of [null, -1, 0.5, "", "-1", "1.0", "1e3", " 1", "0x1"]) {
    expect(count({ ...metadata, snapshot_mark: mark }), String(mark)).toBeUndefined()
  }
  for (const field of ["xmin", "xmax", "xip_list"]) {
    expect(count({ ...metadata, [field]: undefined }), `missing ${field}`).toBeUndefined()
    for (const id of [null, 0, 1, "", "-1", "1.0", "1e3", " 1", "0x1"]) {
      const value = field === "xip_list" ? ["1", id] : id
      expect(count({ ...metadata, [field]: value }), `${field}=${JSON.stringify(value)}`).toBeUndefined()
    }
  }
})
