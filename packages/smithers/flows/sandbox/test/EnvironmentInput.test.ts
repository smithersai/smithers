import { Effect, Stream } from "effect"
import { spawnSync } from "node:child_process"
import { describe, expect, it } from "vitest"
import { environmentInput } from "../src/internal/environmentInput.ts"

const wireBytes = async (input: ReturnType<typeof environmentInput>) => {
  if (input.stdin === undefined) return undefined
  return Buffer.concat(Array.from(await Effect.runPromise(Stream.runCollect(input.stdin))))
}

describe("environment input", () => {
  it("frames every combination of removal, empty assignment and multiline assignment ahead of each byte", async () => {
    // A missing channel and a present but empty channel have different
    // meanings to transports that enable stdin only when given a stream.
    const bodies = [
      undefined,
      new Uint8Array(),
      ...Array.from({ length: 256 }, (_, byte) => Uint8Array.of(17, byte, 19).subarray(1, 2))
    ]
    let cases = 0
    for (const remove of [[], ["-u", "DROP"]]) {
      for (const empty of [[], ["'EMPTY='"]]) {
        for (const label of [[], ["'LABEL=λ x\nend\n'"]]) {
          const operands = [...remove, ...empty, ...label]
          // Node's base64 codec is independent of the Effect encoder.
          const line = operands.length === 0 ? "" : Buffer.from(operands.join(" ")).toString("base64") + "\n"
          for (const body of bodies) {
            const expected = line === "" && body === undefined
              ? undefined
              : Buffer.concat([Buffer.from(line), body ?? new Uint8Array()])
            const actual = await wireBytes(environmentInput(operands, body))
            expect(actual, JSON.stringify({ operands, body })).toEqual(expected)
            cases++
          }
        }
      }
    }
    expect(cases).toBe(8 * 258)
  })

  it("lets the guest consume exactly one line before binary stdin, including a second frame-shaped line", async () => {
    const body = Buffer.concat([
      Buffer.from("QUJDRA==\n"),
      Buffer.from(Array.from({ length: 256 }, (_, byte) => byte))
    ])
    const label = "λ x\nend\n\n"
    const input = environmentInput(["-u", "DROP", "'EMPTY='", `'LABEL=${label}'`], body)
    const command = "printf \"%s|\" \"${DROP-unset}\" \"${EMPTY-unset}\" \"$smthrs_env\" \"$LABEL\"; cat"
    const guest = spawnSync("sh", ["-c", `${input.script}exec ${input.prefix}/bin/sh -c '${command}'`], {
      env: { DROP: "inherited", EMPTY: "inherited", smthrs_env: "parent" },
      input: await wireBytes(input),
      timeout: 5000
    })
    expect(guest.error).toBeUndefined()
    expect(guest.status, guest.stderr.toString()).toBe(0)
    expect(guest.stdout).toEqual(Buffer.concat([Buffer.from(`unset||parent|${label}|`), body]))
  })

  it("accepts EOF immediately after the delimiter and rejects EOF one byte earlier", async () => {
    const input = environmentInput(["LABEL=complete"], undefined)
    const wire = await wireBytes(input)
    expect(wire?.at(-1)).toBe(10)
    const script = `${input.script}exec ${input.prefix}/bin/sh -c 'printf %s "$LABEL"; cat'`
    for (const terminated of [true, false]) {
      const guest = spawnSync("sh", ["-c", script], {
        env: {},
        input: terminated ? wire : wire?.subarray(0, -1),
        encoding: "utf8",
        timeout: 5000
      })
      expect(guest.error).toBeUndefined()
      expect(guest.status, guest.stderr).toBe(terminated ? 0 : 125)
      expect(guest.stdout).toBe(terminated ? "complete" : "")
    }
  })
})
