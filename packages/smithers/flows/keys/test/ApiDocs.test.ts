import { syncCrypto } from "@smthrs/crypto"
import * as EffectDigest from "effect/crypto/Digest"
import * as Effect from "effect/Effect"
import * as Hex from "effect/encoding/Hex"
import * as Layer from "effect/Layer"
import * as PlatformError from "effect/PlatformError"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import { readFileSync } from "node:fs"
import { expect, expectTypeOf, it } from "vitest"
import { DerivedKey, deriveKey, KeyDerivationError, type KeyV1 } from "../src/index.ts"

const api = readFileSync(new URL("../docs/api.md", import.meta.url), "utf8")

it("documents the DerivedKey codec with its Digest decoding service", () => {
  expectTypeOf(DerivedKey).toExtend<Schema.Codec<KeyV1, unknown, EffectDigest.Digest, never>>()
  expectTypeOf<typeof DerivedKey["DecodingServices"]>().toEqualTypeOf<EffectDigest.Digest>()
  expectTypeOf<typeof DerivedKey["EncodingServices"]>().toEqualTypeOf<never>()

  expect(api).toContain("const DerivedKey: Schema.Codec<KeyV1, unknown, EffectDigest.Digest, never>")
})

it("documents the cause-preserving factory separately from the public-field constructor", () => {
  const signature = api.match(/constructor\(([\s\S]*?)\n  \)/)?.[1]
  expect(signature).toBeDefined()
  expect(signature).toContain("readonly code: KeyDerivationErrorCode")
  expect(signature).toContain("readonly message: string")
  expect(signature).not.toContain("cause")
  expect(api).toContain("static new(")

  const cause = new Error("digest unavailable")
  const error = KeyDerivationError.new({ code: "digest_failed", message: "Digest unavailable", cause })
  expect(error.cause).toBe(cause)
  expect(Object.keys(error)).not.toContain("cause")
})

const troubleshooting = readFileSync(new URL("../docs/troubleshooting.md", import.meta.url), "utf8")
const brokenDigest = EffectDigest.Digest.of({
  digest: () => Effect.die(PlatformError.systemError({ _tag: "Unknown", module: "test-host", method: "digest" })),
  digestHex(algorithm, data) {
    return Effect.map(this.digest(algorithm, data), Hex.encode)
  }
})

it.each([
  { code: "canonicalization_failed", material: { value: 1n }, digest: syncCrypto },
  { code: "digest_failed", material: { value: 1 }, digest: brokenDigest }
])("documents $code messages at the deriveKey and DerivedKey boundaries", ({ code, material, digest }) => {
  const layer = Layer.succeed(EffectDigest.Digest)(digest)
  const failure = Effect.runSync(deriveKey(material).pipe(Effect.flip, Effect.provide(layer)))
  expect(failure.code).toBe(code)
  const section = troubleshooting.split(`## \`${code}\``)[1]!.split("\n## ")[0]!
  const messages = [...section.matchAll(/```text\n([^\n]+)\n```/g)].map((match) => match[1])
  expect(messages).toEqual([failure.message, `[${code}] ${failure.message}`])
  const schemaFailure = Effect.runSync(
    Schema.decodeUnknownEffect(DerivedKey)(material).pipe(Effect.flip, Effect.provide(layer))
  )
  expect(schemaFailure.message).toContain(messages[1])
})

const refusals: ReadonlyArray<readonly [string, unknown]> = [
  ["redacted value cannot be keyed", Redacted.make("x")],
  ["invalid date", new Date(NaN)],
  ["NaN cannot be keyed", NaN],
  ["Infinity cannot be keyed", Infinity],
  ["-Infinity cannot be keyed", -Infinity],
  ["undefined cannot be keyed", undefined],
  ["symbol cannot be keyed", Symbol("x")],
  ["function cannot be keyed", () => 1],
  ["unsupported collection cannot be keyed", Object.setPrototypeOf(new Map(), null)],
  ["URL without a serializer cannot be keyed", Object.setPrototypeOf(new URL("https://example.test/a"), null)]
]

it.each(refusals)("documents the refusal message: %s", (message, material) => {
  const failure = Effect.runSync(
    deriveKey(material).pipe(Effect.flip, Effect.provideService(EffectDigest.Digest, syncCrypto))
  )
  expect(failure).toMatchObject({ code: "canonicalization_failed", message })
  const section = api.split("### KeyDerivationError\n")[1]!.split("\n### ")[0]!
  expect(section).toContain(`\`${message}\``)
})

it.each(["src/DerivedKey.ts", "src/KeyV1.ts", "src/deriveKey.ts", "examples/identities.ts"])(
  "%s names Digest, not Crypto, as the required service",
  (path) => {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8")
    expect(source).toContain("Digest")
    expect(source).not.toMatch(/\bCrypto\b/)
  }
)

const keyMaterial = readFileSync(new URL("../docs/concepts/key-material.md", import.meta.url), "utf8")
const keyOf = (material: unknown) =>
  Effect.runSync(deriveKey(material).pipe(Effect.result, Effect.provideService(EffectDigest.Digest, syncCrypto)))

const erased: ReadonlyArray<readonly [row: string, left: unknown, right: unknown]> = [
  ["Property order", { a: 1, b: 2 }, { b: 2, a: 1 }],
  ["`-0`", { n: -0 }, { n: 0 }],
  ["A member whose value is `undefined`", { a: 1, b: undefined }, { a: 1 }],
  ["A member whose value is a function or a symbol", { a: 1, b: () => 1, c: Symbol("c") }, { a: 1 }],
  ["A boxed `String`, `Number` or `Boolean`", [Object("s"), Object(1), Object(true)], ["s", 1, true]]
]

it("lists exactly the distinctions that leave a key unchanged", () => {
  const table = keyMaterial.split("| In your value")[1]!.split("\n\n")[0]!
  const rows = [...table.matchAll(/^\| (?!-)(.+?) +\|/gm)].map((match) => match[1])
  expect(rows).toEqual(erased.map(([row]) => row))
  for (const [row, left, right] of erased) {
    const key = keyOf(left)
    expect(key._tag, row).toBe("Success")
    expect(key, row).toEqual(keyOf(right))
  }
})

it.each([
  ["An `effect` `Redacted`, at any depth", { token: Redacted.make("a") }],
  ["`undefined`, a function, or a symbol as the whole input or as an array element", [undefined]],
  ["An invalid `Date`", new Date(Number.NaN)],
  ["`NaN`, `Infinity`, and `-Infinity`", { n: Number.NaN }],
  ["A `BigInt`", { n: 1n }]
])("documents that derivation refuses %s", (item, material) => {
  expect(keyMaterial.split("## Values with no canonical form")[1]).toContain(`- ${item}`)
  expect(keyOf(material)).toMatchObject({ _tag: "Failure", failure: { code: "canonicalization_failed" } })
})
