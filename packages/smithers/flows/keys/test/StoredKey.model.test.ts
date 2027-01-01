import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { expect, it } from "vitest"
import { StoredKey } from "../src/StoredKey.ts"

const alphabet = "0123456789abcdef"
const decode = Schema.decodeUnknownOption(StoredKey)
const encode = Schema.encodeUnknownOption(StoredKey)

const check = (input: string) => {
  const body = input.slice(5)
  const valid = input.startsWith("key1_") && body.length === 64 && [...body].every((c) => alphabet.includes(c))
  const expected = valid ? input : undefined
  expect(Option.getOrUndefined(decode(input)), input).toBe(expected)
  expect(Option.getOrUndefined(encode(input)), input).toBe(expected)
}

it("matches the storage grammar for every ASCII replacement at every position", () => {
  const sample = "key1_" + alphabet.repeat(4)
  for (let i = 0; i < sample.length; i++) {
    for (let code = 0; code < 128; code++) {
      check(sample.slice(0, i) + String.fromCharCode(code) + sample.slice(i + 1))
    }
  }
})

it("matches the storage grammar for each body length from 0 through 128", () => {
  for (let length = 0; length <= 128; length++) {
    check("key1_" + "a".repeat(length))
  }
})
