import type { AtomicBatchResponse } from "@smthrs/kernel/FileSystem"
import { Effect, Result } from "effect"
import { isDeepStrictEqual } from "node:util"
import { describe, expect, it } from "vitest"
import * as Protocol from "../src/internal/AtomicFileSystemProtocol.ts"
import type { AtomicHelperFaultCode } from "../src/internal/AtomicHelperFault.ts"

const rootIdentity = "1:2"
const limits = { request: 4096, response: 4096, content: 1024, stderr: 128, batchSize: 128, batchEntry: 512 }
const fault = (code: AtomicHelperFaultCode) =>
  expect.objectContaining({ _tag: "@smthrs/platform-node/AtomicHelperFault", code })

function* sequences<A>(alphabet: ReadonlyArray<A>, remaining: number): Generator<Array<A>> {
  yield []
  if (remaining === 0) return
  for (const tail of sequences(alphabet, remaining - 1)) {
    for (const head of alphabet) yield [head, ...tail]
  }
}

describe("atomic batch response correspondence", () => {
  it("accepts exactly the stable grouping of requests by path, preserving each member's result", () => {
    // UTF-16 order differs from code point order. Grouping into these two buckets
    // gives the expected sequence without checking adjacent entries or tracking seen indices.
    const paths = ["/\u{10000}", "/\uE000"]
    const identities = paths.flatMap((path) => [0, 1, 2, 3].map((index) => ({ index, path })))
    let checked = 0
    let accepted = 0
    for (const names of sequences(paths, 3)) {
      if (names.length === 0) continue
      const requests = names.map((path) => ({ operation: "readDirectory" as const, path }))
      const indexed = names.map((path, index) => ({ index, path }))
      const expected = paths.flatMap((key) => indexed.filter(({ path }) => path === key))
      for (const reply of sequences(identities, 3)) {
        const entries = reply.map(({ index, path }) => ({
          index,
          path,
          result: { ok: true, value: [`file-${index}`] }
        }))
        const run = () =>
          Effect.runSync(Protocol.convert<AtomicBatchResponse>(
            { operation: "batch", rootIdentity, requests },
            { rootIdentity, entries },
            limits
          ))
        checked++
        if (!isDeepStrictEqual(reply, expected)) {
          expect(run, JSON.stringify({ names, reply })).toThrowError(fault("batch_malformed"))
          continue
        }
        const response = run()
        expect(response.rootIdentity).toBe(rootIdentity)
        expect(response.entries.map(({ index, path, result }) => ({ index, path, value: Result.getOrThrow(result) })))
          .toEqual(expected.map(({ index, path }) => ({
            index,
            path,
            value: { operation: "readDirectory", paths: [`file-${index}`] }
          })))
        accepted++
      }
    }
    // 14 nonempty request lists x 585 replies, including missing, extra and out-of-range members.
    expect({ checked, accepted }).toEqual({ checked: 8190, accepted: 14 })
  })

  it("charges a failed member in UTF-8 bytes, independently of its siblings and the frame limit", () => {
    const path = "/雪"
    const request: Protocol.FramedRequest = {
      operation: "batch",
      rootIdentity,
      requests: [
        { operation: "readDirectory", path },
        { operation: "stat", path },
        { operation: "resolve", path }
      ]
    }
    const failure = { ok: false, code: "ENOENT", syscall: "stat", message: "見つかりません 📁" }
    const entries = [
      { index: 0, path, result: { ok: true, value: ["b", "a"] } },
      { index: 1, path, result: failure },
      { index: 2, path, result: { ok: true, value: { path, target: null } } }
    ]
    const body = Buffer.from(JSON.stringify({ ok: true, value: { rootIdentity, entries } }))
    const frame = Buffer.concat([Buffer.from(`flows-atomic/1 ${body.length}\n`), body])
    const exact = { ...limits, response: body.length, batchEntry: Buffer.byteLength(JSON.stringify(failure)) }
    const envelope = Protocol.decode(frame, exact)
    const answer = Effect.runSync(Protocol.convert<AtomicBatchResponse>(request, envelope.value, exact))
    expect(answer.entries).toMatchObject([
      { index: 0, path, result: { _tag: "Success", success: { operation: "readDirectory", paths: ["a", "b"] } } },
      {
        index: 1,
        path,
        result: {
          _tag: "Failure",
          failure: {
            reason: {
              _tag: "NotFound",
              method: "stat",
              pathOrDescriptor: path,
              syscall: "stat",
              description: failure.message
            }
          }
        }
      },
      {
        index: 2,
        path,
        result: { _tag: "Success", success: { operation: "resolve", resolution: { path, target: null } } }
      }
    ])
    expect(() => Protocol.convert(request, envelope.value, { ...exact, batchEntry: exact.batchEntry - 1 }))
      .toThrowError(fault("batch_malformed"))
    expect(() => Protocol.decode(frame, { ...exact, response: exact.response - 1 }))
      .toThrowError(fault("response_length_invalid"))
  })
})

describe("batch listings", () => {
  const listing = (operation: "glob" | "readDirectory", value: ReadonlyArray<unknown>) => {
    const member = operation === "glob" ? { operation, path: "*", root: "/" } : { operation, path: "/" }
    const entries = [{ index: 0, path: member.path, result: { ok: true, value } }]
    const response = Effect.runSync(Protocol.convert<AtomicBatchResponse>(
      { operation: "batch", rootIdentity, requests: [member] },
      { rootIdentity, entries },
      { ...limits, response: 2_000_000, batchEntry: 2_000_000 }
    ))
    return Result.getOrThrow(response.entries[0]!.result)
  }

  it.each(["glob", "readDirectory"] as const)("returns distinct %s names in UTF-16 order", (operation) => {
    // Two spellings of é remain distinct. Projecting onto this ordered alphabet
    // loses a position exactly when there is a repeated or invalid entry.
    const ordered = ["e\u0301", "\u00E9", "\u{10000}", "\uE000"]
    let checked = 0
    let accepted = 0
    for (const names of sequences([...ordered, "a\0b", null], 4)) {
      const paths = ordered.filter((name) => names.includes(name))
      if (names.length === paths.length) {
        expect(listing(operation, names)).toEqual({ operation, paths })
        accepted++
      } else {
        expect(() => listing(operation, names), JSON.stringify(names)).toThrowError(fault("entries_malformed"))
      }
      checked++
    }
    expect({ checked, accepted }).toEqual({ checked: 1555, accepted: 65 })
  })

  it("accepts 100,000 distinct entries and rejects one more within the byte budget", () => {
    const names = Array.from({ length: 100_000 }, (_, index) => String(index).padStart(5, "0"))
    const result = listing("readDirectory", [...names].reverse())
    if (result.operation !== "readDirectory") throw new Error(`unexpected operation ${result.operation}`)
    expect(result.paths).toHaveLength(names.length)
    expect(result.paths.every((name, index) => name === names[index])).toBe(true)
    expect(() => listing("readDirectory", [...names, "100000"])).toThrowError(fault("entries_malformed"))
  })
})
