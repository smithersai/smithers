import { Effect, Layer, Stream } from "effect"
import * as EffectDigest from "effect/crypto/Digest"
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import * as Crypto from "../src/index.ts"

const detached = (): Uint8Array => {
  const chunk = new Uint8Array([2, 3])
  structuredClone(chunk.buffer, { transfer: [chunk.buffer] })
  return chunk
}

describe("digestStream chunk admission", () => {
  it.each([
    { label: "a detached chunk", makeChunk: detached },
    { label: "an object without slots", makeChunk: () => Object.create(Uint8Array.prototype) as Uint8Array }
  ])("fails with invalid_input for $label", async ({ makeChunk }) => {
    const chunks = Stream.fromIterable([new Uint8Array([1]), makeChunk()])
    const result = await Effect.runPromise(Effect.result(Crypto.digestStream(chunks)))
    if (result._tag !== "Failure") throw new Error("expected digestStream to fail")
    expect(result.failure).toBeInstanceOf(Crypto.Sha256Error)
    expect(result.failure.code).toBe("invalid_input")
    expect(result.failure.cause).toBeInstanceOf(TypeError)
  })
})

describe("Uuid.v5 host output", () => {
  it("leaves a retained host Buffer unchanged", async () => {
    const retained = Buffer.from(Array.from({ length: 20 }, (_, index) => index))
    const before = [...retained]
    const host = EffectDigest.Digest.of({
      digest: () => Effect.succeed(retained),
      digestHex: () => Effect.succeed(retained.toString("hex"))
    })
    const uuid = await Effect.runPromise(
      Crypto.Uuid.v5("6ba7b810-9dad-11d1-80b4-00c04fd430c8", "name").pipe(
        Effect.provide(Layer.succeed(EffectDigest.Digest, host))
      )
    )
    expect(uuid).toBe("00010203-0405-5607-8809-0a0b0c0d0e0f")
    expect([...retained]).toEqual(before)
  })
})

describe("README public API", () => {
  it("names every root runtime export", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8")
    const section = readme.split("## Public API\n")[1]!.split("\n## ")[0]!
    const missing = Object.keys(Crypto).filter((name) => !new RegExp(`\`${name}[\`(.]`).test(section))
    expect(missing).toEqual([])
  })

  it("installs every package the example imports", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8")
    const installed = /npm install (.*)/.exec(readme)![1]!.replaceAll("@next", "").split(" ")
    const example = readme.split("## Example\n")[1]!.split("\n## ")[0]!
    const imported = Array.from(example.matchAll(/from "((?:@[^/"]+\/)?[^/"]+)/g), (match) => match[1])
    expect(imported.length).toBeGreaterThan(0)
    expect(installed).toEqual(expect.arrayContaining(imported))
  })
})
