import { Effect, Schedule } from "effect"
import { expect, test } from "vitest"
import { requests } from "../src/internal/Request.ts"
import * as ShapeSource from "../src/ShapeSource.ts"

const url = "https://electric.test/v1/shape"
const cursor = { handle: "notes", offset: "12_3" }
const headers = {
  "electric-handle": cursor.handle,
  "electric-offset": cursor.offset,
  "electric-schema": JSON.stringify({ id: { type: "text" } }),
  "electric-cursor": "42"
}
const change = { key: "a", value: { id: "🌱" }, headers: { operation: "insert" } }
const log = JSON.stringify([change, { headers: { control: "up-to-date" } }])
const metadata = { xmin: "10", xmax: "14", xip_list: ["12"], snapshot_mark: "9007199254740993" }
const snapshot = JSON.stringify({ metadata, data: [change] })

// The protocol's acceptance table. Bits in order from low to high are handle, offset, schema and cursor.
// A subset needs its own envelope and has no dependency on the log headers, even when they are present.
const modes = [
  { name: "initial", query: "offset=-1", masks: [0b0111, 0b1111], accepts: "log" },
  // Only a parameter name can select a subset. An opaque handle can contain the same prefix.
  { name: "resume", query: "offset=11_0&handle=subset__notes&live=false", masks: [0b0111, 0b1111], accepts: "log" },
  { name: "live", query: "offset=11_0&live=true", masks: [0b1011, 0b1111], accepts: "log" },
  { name: "subset", query: "offset=11_0&subset__limit=1", masks: undefined, accepts: "snapshot" }
]
const replies = [
  { name: "idle", body: null, kind: "log" },
  { name: "empty batch", body: "[]", kind: "log" },
  { name: "change", body: log, kind: "log" },
  { name: "snapshot", body: snapshot, kind: "snapshot" },
  { name: "empty body", body: "", kind: "invalid" },
  { name: "missing closing bracket", body: log.slice(0, -1), kind: "invalid" }
]

test.each(modes)("$name accepts only complete replies with the matching envelope and headers", async (mode) => {
  await Effect.runPromise(Effect.gen(function*() {
    for (let mask = 0; mask < 16; mask++) {
      const fields = Object.entries(headers).filter((_, i) => (mask & (1 << i)) !== 0)
      for (const { name, body, kind } of replies) {
        const label = `${name}, headers ${mask.toString(2).padStart(4, "0")}`
        const status = body === null ? 204 : 200
        const original = new Response(body, { status, headers: Object.fromEntries(fields) })
        const events: Array<string> = []
        const accepted: Array<unknown> = []
        const validated: Array<Response> = []
        const { request } = yield* requests(
          {
            id: mode.name,
            retry: Schedule.recurs(1),
            onValidatedResponse: (reply) => Effect.sync(() => void validated.push(reply))
          },
          { request: () => Effect.succeed(original) },
          (event) => Effect.sync(() => events.push(event._tag)),
          (receipt) => accepted.push(receipt)
        )
        const result = yield* Effect.result(request(`${url}?${mode.query}`, {}))
        const valid = kind === mode.accepts && (mode.masks === undefined || mode.masks.includes(mask))
        expect(result._tag, label).toBe(valid ? "Success" : "Failure")
        if (result._tag === "Success") {
          const reply = result.success
          expect(reply.status, label).toBe(status)
          expect([...reply.headers], label).toEqual([...original.headers])
          expect(yield* Effect.promise(() => reply.text()), label).toBe(body ?? "")
          expect(validated, label).toHaveLength(1)
          expect(validated[0], label).toBe(original)
        } else {
          expect(result.failure, label).toMatchObject({
            _tag: "Unreadable",
            status,
            bytes: new TextEncoder().encode(body ?? "").byteLength
          })
          expect(validated, label).toEqual([])
        }
        expect(events, label).toEqual(valid ? ["Sent", "Succeeded"] : ["Sent"])
        expect(accepted, label).toStrictEqual(valid && kind === "log" ? [cursor] : [])
      }
    }
  }))
})

// Both streams deliver exactly the same complete JSON prefix. Only one reaches a clean end of stream.
test.each([
  { name: "live", query: "offset=11_0&live=true", body: log },
  { name: "subset", query: "offset=11_0&subset__limit=1", body: snapshot }
])("$name retries a failed read even after the final JSON byte", async ({ name, query, body }) => {
  const input = `${url}?${query}`
  const source: ShapeSource.Source = { request: () => Effect.sync(() => new Response(body + "\n", { headers })) }
  await Effect.runPromise(
    Effect.gen(function*() {
      const faults = yield* ShapeSource.Faults
      const trace: Array<unknown> = []
      const { request } = yield* requests(
        {
          id: name,
          retry: Schedule.recurs(1),
          onValidatedResponse: () => Effect.sync(() => void trace.push("validated"))
        },
        yield* ShapeSource.ShapeSource,
        (event) =>
          Effect.gen(function*() {
            trace.push(event)
            if (event._tag === "Failed") yield* faults.heal
          }),
        (receipt) => trace.push(receipt)
      )

      yield* faults.cut(-1)
      const clean = yield* request(input, {})
      expect(yield* Effect.promise(() => clean.text())).toBe(body)
      const sent = { _tag: "Sent" }
      const succeeded = { _tag: "Succeeded" }
      const success = name === "live" ? [sent, cursor, succeeded, "validated"] : [sent, succeeded, "validated"]
      expect(trace).toStrictEqual(success)

      trace.length = 0
      yield* faults.drop(-1)
      const recovered = yield* request(input, {})
      expect(yield* Effect.promise(() => recovered.text())).toBe(body + "\n")
      const failed = { _tag: "Failed" }
      const failure = name === "live" ? [sent, undefined, failed] : [sent, failed]
      expect(trace).toStrictEqual([...failure, ...success])
      expect((yield* faults.sent).map((sent) => sent.href)).toEqual([input, input, input])
    }).pipe(Effect.provide(ShapeSource.layerFaulty()), Effect.provideService(ShapeSource.ShapeSource, source))
  )
})
