import { isDeepStrictEqual } from "node:util"
import { describe, expect, it } from "vitest"
import { split } from "../src/internal/split.ts"

const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true })
const encode = (value: unknown) => encoder.encode(JSON.stringify(value))
const decode = (bytes: Uint8Array): unknown => JSON.parse(decoder.decode(bytes))

const kinds = ["sum", "gauge", "histogram", "exponentialHistogram", "summary"] as const
type Kind = typeof kinds[number]

// Project the original two series onto any ordered subset of their five points.
// In particular, a singleton gives the exact wire cost without estimating wrappers.
const labels = ["a", "雪".repeat(100), "b😀", "c\n", "δ".repeat(15)]
const ids = labels.map((_, i) => i)
const series = (name: string, kind: Kind, selected: ReadonlyArray<number>) => ({
  name,
  unit: "ms",
  [kind]: {
    ...(kind === "sum" ? { isMonotonic: true, aggregationTemporality: 2 } : {}),
    dataPoints: selected.map((id) => ({
      timeUnixNano: String(id + 1),
      attributes: [{ key: "label", value: { stringValue: labels[id] } }],
      ...(kind === "sum" || kind === "gauge" ? { asInt: String(id) } : { count: "1", sum: id })
    }))
  }
})

const request = (left: Kind, right: Kind, selected: ReadonlyArray<number>) => {
  const first = selected.filter((id) => id < 3)
  const second = selected.filter((id) => id >= 3)
  const metrics = [
    ...(first.length ? [series("first", left, first)] : []),
    ...(second.length ? [series("second", right, second)] : [])
  ]
  return {
    resourceMetrics: [{
      resource: { attributes: [{ key: "service.name", value: { stringValue: "計測" } }] },
      scopeMetrics: [{ scope: { name: "timer", version: "1" }, metrics }]
    }]
  }
}

describe("OTLP metric partitioning", () => {
  it.each(kinds)("preserves exactly the fitting points of %s followed by every metric kind", (left) => {
    for (const right of kinds) {
      const project = (selected: ReadonlyArray<number>) => request(left, right, selected)
      const input = encode(project(ids))
      const sizes = ids.map((id) => encode(project([id])).byteLength)
      const limits = new Set(sizes.flatMap((size) => [size - 1, size, size + 1, size + 2]))
      limits.add(input.byteLength)
      limits.add(input.byteLength * 2)

      for (const maxBytes of limits) {
        const fitting = ids.filter((id) => sizes[id]! <= maxBytes)
        for (const maxRecords of [1, 2, 3, 4, 5]) {
          const context = JSON.stringify({ left, right, maxBytes, maxRecords, fitting })
          const { requests, oversized } = split(input, maxBytes, maxRecords)
          expect(oversized, context).toBe(ids.length - fitting.length)
          let remaining = fitting
          for (const bytes of requests) {
            expect(bytes.byteLength, context).toBeLessThanOrEqual(maxBytes)
            const body = decode(bytes)
            // Any nonempty prefix up to the record limit is legal. Compare the
            // entire envelope, including the grouping of adjacent points.
            const prefixes = remaining.slice(0, maxRecords).map((_, i) => project(remaining.slice(0, i + 1)))
            const match = prefixes.findIndex((prefix) => isDeepStrictEqual(body, prefix))
            expect(match, context).toBeGreaterThanOrEqual(0)
            remaining = remaining.slice(match + 1)
          }
          expect(remaining, context).toEqual([])
        }
      }
    }
  })

  it("keeps same-index gauges separate across scopes and resources and counts an empty gauge once", () => {
    const scope = (name: string, ...values: Array<number>) => ({
      scope: { name },
      metrics: [{ name: "load", gauge: { dataPoints: values.map((asDouble) => ({ asDouble })) } }]
    })
    const resource = (schemaUrl: string, ...scopeMetrics: Array<ReturnType<typeof scope>>) => ({
      schemaUrl,
      scopeMetrics
    })
    const empty = scope("idle")
    const a = "https://example.org/a"
    const b = "https://example.org/b"
    const input = {
      resourceMetrics: [
        resource(a, scope("one", 1, 2), scope("two", 3, 4)),
        resource(b, scope("one", 5, 6), empty)
      ]
    }
    const { requests, oversized } = split(encode(input), 4096, 3)
    expect(oversized).toBe(0)
    expect(requests.map(decode)).toEqual([
      { resourceMetrics: [resource(a, scope("one", 1, 2), scope("two", 3))] },
      { resourceMetrics: [resource(a, scope("two", 4)), resource(b, scope("one", 5, 6))] },
      { resourceMetrics: [resource(b, empty)] }
    ])
  })
})
