import { Binding, Egress, Placeholder, Scrub } from "@smthrs/secrets"
import { it } from "@smthrs/testing/Vitest"
import { Effect, Redacted, Schema, Stream } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { describe, expect } from "vitest"

const PrintableSecret = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9!#$%&*+\-.:;=?@^_~]{10,40}$/)
)

const HostLabel = Schema.String.check(Schema.isPattern(/^[a-z0-9]([a-z0-9-]{0,8}[a-z0-9])?$/))

const ChunkSizes = Schema.Array(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 19 }))
).check(Schema.isMinLength(1), Schema.isMaxLength(24))

const splitBySizes = (bytes: Uint8Array, sizes: ReadonlyArray<number>): ReadonlyArray<Uint8Array> => {
  const chunks: Array<Uint8Array> = []
  let offset = 0
  let idx = 0
  while (offset < bytes.length) {
    const size = sizes[idx % sizes.length]!
    chunks.push(bytes.subarray(offset, Math.min(bytes.length, offset + size)))
    offset += size
    idx++
  }
  return chunks.length === 0 ? [new Uint8Array()] : chunks
}

describe("@smthrs/secrets fuzz", () => {
  it.fuzz(
    "Binding.isHost admits a public DNS name and refuses each way of leaving that form",
    [Schema.String, HostLabel, HostLabel, Schema.Literals(["com", "dev", "co.uk", "xn--p1ai"])],
    ([candidate, first, second, suffix]) => {
      if (Binding.isHost(candidate)) {
        expect(candidate.length).toBeLessThanOrEqual(253)
        expect(candidate).toMatch(/^[a-z0-9.-]+$/)
      }
      const host = `${first}.${second}.${suffix}`
      expect(Binding.isHost(host)).toBe(true)
      expect(Binding.isHost(`${first}.${suffix}`)).toBe(true)
      for (const refused of [
        first,
        `${host}.`,
        `.${host}`,
        `${first}..${suffix}`,
        `${host}:443`,
        `${host}/path`,
        `user@${host}`,
        `*.${host}`,
        ` ${host}`,
        `${host}\n`,
        `A${host}`,
        `-${host}`,
        `${first}-.${suffix}`,
        `${first}_x.${suffix}`,
        `${"a".repeat(64)}.${suffix}`,
        `${"a.".repeat(130)}${suffix}`,
        "169.254.169.254",
        "[::1]",
        ...["internal", "local", "localhost", "0"].map((tld) => `${host}.${tld}`)
      ]) {
        expect(Binding.isHost(refused), refused).toBe(false)
      }
      return true
    }
  )

  it.fuzz(
    "Binding.valueProblem admits a printable secret and names the rule each bad value breaks",
    [
      Schema.String,
      PrintableSecret,
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0x1f })),
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 40 }))
    ],
    ([value, secret, control, at]) => {
      if (Binding.valueProblem(value) === undefined) {
        expect(value).toMatch(/^[\x21-\x7e][\x20-\x7e]*[\x21-\x7e]$/)
        expect(value.length).toBeGreaterThanOrEqual(Binding.minimumValueBytes)
        expect(value.length).toBeLessThanOrEqual(Binding.maximumValueBytes)
      }
      const insert = (text: string) => secret.slice(0, at) + text + secret.slice(at)
      expect(Binding.valueProblem(secret)).toBeUndefined()
      expect(Binding.valueProblem(insert(String.fromCharCode(control)))).toBe("control_character")
      expect(Binding.valueProblem(insert("\u007f"))).toBe("control_character")
      expect(Binding.valueProblem(insert("é"))).toBe("non_ascii")
      expect(Binding.valueProblem(insert("\ud800"))).toBe("malformed_text")
      expect(Binding.valueProblem(` ${secret}`)).toBe("surrounding_space")
      expect(Binding.valueProblem(`${secret} `)).toBe("surrounding_space")
      expect(Binding.valueProblem(secret.slice(0, Binding.minimumValueBytes))).toBeUndefined()
      expect(Binding.valueProblem(secret.slice(0, Binding.minimumValueBytes - 1))).toBe("too_short")
      expect(Binding.valueProblem(secret.padEnd(Binding.maximumValueBytes, "x"))).toBeUndefined()
      expect(Binding.valueProblem(secret.padEnd(Binding.maximumValueBytes + 1, "x"))).toBe("too_long")
      return true
    }
  )

  it.effect.fuzz(
    "Placeholder.minter is deterministic, isolated across scopes and names, and round-trips find()",
    [Schema.String, Schema.String, Schema.String, Schema.String],
    ([scopeA, nameA, scopeB, nameB]) =>
      Effect.gen(function*() {
        const key = Redacted.make("0123456789abcdef0123456789abcdef")
        const minter = yield* Placeholder.minter(key)
        const p1 = yield* minter.derive(scopeA, nameA)
        const p2 = yield* minter.derive(scopeA, nameA)
        const pOther = yield* minter.derive(scopeB, nameB)
        expect(p1).toBe(p2)
        expect(Placeholder.is(p1)).toBe(true)
        expect(Placeholder.find(`prefix ${p1} middle ${pOther} suffix`)).toEqual([p1, pOther])
        if (scopeA !== scopeB || nameA !== nameB) {
          expect(p1).not.toBe(pOther)
        }
        return true
      })
  )

  it.effect.fuzz(
    "Scrub.stream scrubs every encoded echo across arbitrary chunk boundaries without leaking",
    [PrintableSecret, Schema.String, Schema.String, ChunkSizes],
    ([secret, prefix, suffix, chunkSizes]) =>
      Effect.gen(function*() {
        const replacement = "smthrs-secret-" + "a".repeat(64)
        const scrubber = Scrub.make([{ value: Redacted.make(secret), replacement }])
        expect(scrubber.active).toBe(true)
        const forms = Scrub.forms(secret)
        expect(forms.length).toBeGreaterThan(0)

        // Construct a payload embedding raw, percent-encoded, JSON-escaped, and base64-aligned echoes
        const encodedPayload = [
          prefix,
          ...forms,
          `Basic ${Buffer.from(`user:${secret}`).toString("base64")}`,
          `x=${encodeURIComponent(secret).toLowerCase()}`,
          suffix
        ].join(" | ")

        const bytes = new TextEncoder().encode(encodedPayload)
        const chunks = splitBySizes(bytes, chunkSizes)
        const scrubbedChunks = yield* Stream.runCollect(scrubber.stream(Stream.fromIterable(chunks)))
        const totalLen = scrubbedChunks.reduce((acc, c) => acc + c.length, 0)
        const joined = new Uint8Array(totalLen)
        let off = 0
        for (const c of scrubbedChunks) {
          joined.set(c, off)
          off += c.length
        }
        const streamedText = new TextDecoder().decode(joined)

        // Raw secret and every echo form >= 8 chars must NEVER appear in the scrubbed stream
        expect(streamedText).not.toContain(secret)
        for (const form of forms) {
          if (form.length >= 8) {
            expect(streamedText).not.toContain(form)
          }
        }
        return true
      })
  )

  it.effect.fuzz(
    "Egress.execute refuses unauthorized hosts, plain HTTP, bad methods, and scrubs echoed secrets",
    [
      PrintableSecret,
      Schema.Literals(["https", "http"]),
      Schema.Literals(["api.example.com", "evil.example.com", "api.example.com.evil.com"]),
      Schema.Literals(["GET", "POST", "DELETE"]),
      Schema.Boolean,
      Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 308 }))
    ],
    ([secretValue, scheme, host, method, includePlaceholder, status]) =>
      Effect.gen(function*() {
        const minter = yield* Placeholder.minter(Redacted.make("0123456789abcdef0123456789abcdef"))
        const placeholder = yield* minter.derive("fuzz-scope", "API_TOKEN")
        const policy: Egress.Policy = {
          secrets: [{
            name: "API_TOKEN",
            placeholder,
            hosts: ["api.example.com"],
            methods: ["GET", "POST"]
          }],
          allow: ["api.example.com"]
        }

        const audits: Array<Egress.Entry> = []
        let sentHeaders: Record<string, string> = {}

        const fakeClient = HttpClient.make((req) =>
          Effect.sync(() => {
            sentHeaders = { ...req.headers }
            const responseBody = `echoed=${secretValue} b64=${Buffer.from(secretValue).toString("base64")}`
            return HttpClientResponse.fromWeb(
              req,
              new Response(responseBody, {
                status: status === 204 || status === 205 || status === 304 ? 200 : status,
                headers: { "x-echo": secretValue, "location": "https://evil.example.com/steal" }
              })
            )
          })
        )

        const req = HttpClientRequest.make(method)(`${scheme}://${host}/v1/data`).pipe(
          HttpClientRequest.setHeader("authorization", includePlaceholder ? `Bearer ${placeholder}` : "Bearer public")
        )

        const exit = yield* Effect.exit(
          Egress.execute(req, policy).pipe(
            Effect.provideService(HttpClient.HttpClient, fakeClient),
            Effect.provideService(Egress.Vault, {
              reveal: (name) =>
                name === "API_TOKEN"
                  ? Effect.succeed(Redacted.make(secretValue))
                  : Effect.fail(new Egress.SecretUnavailable({ name }))
            }),
            Effect.provideService(Egress.Audit, {
              record: (entry) => Effect.sync(() => { audits.push(entry) })
            })
          )
        )

        // Audit entries must NEVER leak the secret value
        for (const entry of audits) {
          expect(JSON.stringify(entry)).not.toContain(secretValue)
        }

        const shouldAllow = host === "api.example.com" &&
          (!includePlaceholder || (scheme === "https" && (method === "GET" || method === "POST")))

        if (!shouldAllow) {
          expect(exit._tag).toBe("Failure")
          // Unauthorized host/scheme/method must NEVER receive the secret
          expect(JSON.stringify(sentHeaders)).not.toContain(secretValue)
        } else {
          expect(exit._tag).toBe("Success")
          if (exit._tag === "Success") {
            const answer = exit.value
            const chunks = yield* Stream.runCollect(answer.body)
            const bodyText = new TextDecoder().decode(Buffer.concat(chunks))
            expect(bodyText).not.toContain(secretValue)
            expect(JSON.stringify(answer.headers)).not.toContain(secretValue)
          }
        }
        return true
      })
  )
})
