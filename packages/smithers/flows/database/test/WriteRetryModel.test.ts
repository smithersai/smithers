import { expect, it } from "@effect/vitest"
import * as SqlError from "effect/sql/SqlError"
import * as DurableWriter from "../src/DurableWriter.ts"
import * as WriteRetry from "../src/internal/WriteRetry.ts"

// The model ranks the set of reachable diagnostics, independent of traversal order.
const precedence = ["constraint", "io", "busy", "schema"] as const
const diagnostics = Object.entries(
  {
    SQLITE_CONSTRAINT_UNIQUE: "constraint",
    SQLITE_IOERR_FSYNC: "io",
    SQLITE_BUSY_SNAPSHOT: "busy",
    "40001": "busy",
    "42P01": "schema",
    SQLITE_ERROR: "unknown"
  } as const
)

type Diagnostic = typeof diagnostics[number]

function* chains(depth: number): Generator<ReadonlyArray<Diagnostic>> {
  yield []
  if (depth === 0) return
  for (const tail of chains(depth - 1)) {
    for (const head of diagnostics) yield [head, ...tail]
  }
}

it("preserves write failure precedence and replay eligibility for every cause chain up to three nodes", () => {
  let checked = 0
  for (const chain of chains(3)) {
    const expected = precedence.find((kind) => chain.some(([, label]) => label === kind)) ?? "unknown"
    const nodes: Array<{ code: string; cause?: unknown }> = chain.map(([code]) => ({ code }))
    // End the chain or link its last node to any reachable node, including itself.
    for (let end = -1; end < nodes.length; end++) {
      let cause: unknown = nodes[end]
      for (const node of [...nodes].reverse()) {
        node.cause = cause
        cause = node
      }
      const sql = new SqlError.SqlError({ reason: new SqlError.UnknownError({ cause }) })
      const normalized = DurableWriter.fromSqlError(sql)
      const context = JSON.stringify({ chain, end })
      expect(normalized.code, context).toBe(expected)
      expect(WriteRetry.isRetryableWriteError({ cause: sql }), context).toBe(expected === "busy")
      expect(WriteRetry.isRetryableWriteError({ cause: normalized }), context).toBe(expected === "busy")
      expect(WriteRetry.isRetryableWriteError(cause), context).toBe(false)
      checked++
    }
  }
  expect(checked).toBe(1 + 2 * 6 + 3 * 6 ** 2 + 4 * 6 ** 3)
})
