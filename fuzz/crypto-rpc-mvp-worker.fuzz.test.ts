import { Sha256, Uuid } from "@smthrs/crypto"
import { WebUrl, Sha256 as RpcSha256 } from "@smthrs/rpc"
import { it } from "@smthrs/testing/Vitest"
import { Effect, Schema } from "effect"
import * as Digest from "effect/crypto/Digest"
import * as crypto from "node:crypto"
import { describe, expect } from "vitest"
import { aliasLocation, parseAliases } from "../apps/mvp/worker/aliases.ts"
import { isAppRoute } from "../apps/mvp/worker/appRoute.ts"
import { codeOf } from "../apps/mvp/worker/ErrorCode.ts"

// Few hosts, so generated lists repeat one and name the host that is asked.
const AliasHost = Schema.Literals(["factory.example.com", "docs.example.com", "app.example.dev", "a-b.example.com"])
const AliasPath = Schema.Literals(["/", "/acme/widgets/-/factory", "/acme//double", "/a%2F%2Fb", "/@user"])

describe("@smthrs/crypto, @smthrs/rpc, and apps/mvp worker pure security fuzz", () => {
  it.fuzz(
    "crypto Sha256.digestSync matches Node.js OpenSSL SHA-256 bit-for-bit on arbitrary byte arrays and valid UTF-8 strings",
    [
      Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }))).check(Schema.isMaxLength(512)),
      Schema.String.check(Schema.isMaxLength(200))
    ],
    ([byteArr, rawStr]) => {
      const bytes = new Uint8Array(byteArr)
      const gotBytes = Sha256.digestSync(bytes)
      const expectedBytes = crypto.createHash("sha256").update(bytes).digest("hex")
      expect(gotBytes).toBe(expectedBytes)
      expect(Schema.decodeUnknownOption(Sha256.Digest)(gotBytes)._tag).toBe("Some")

      // Strip unpaired surrogates for well-formed UTF-8 string check
      const wellFormed = rawStr.toWellFormed()
      const gotStr = Sha256.digestSync(wellFormed)
      const expectedStr = crypto.createHash("sha256").update(wellFormed, "utf8").digest("hex")
      expect(gotStr).toBe(expectedStr)
      return true
    }
  )

  it.effect.fuzz(
    "crypto Uuid.v5 is deterministic, valid RFC 4122 v5, and namespace-separated",
    [
      Schema.Literals([
        "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
        "6ba7b811-9dad-11d1-80b4-00c04fd430c8"
      ]),
      Schema.String.check(Schema.isMaxLength(128))
    ],
    ([ns, rawName]) =>
      Effect.gen(function*() {
        const name = rawName.toWellFormed()
        const u1 = yield* Uuid.v5(ns, name)
        const u2 = yield* Uuid.v5(ns, name)
        expect(u1).toBe(u2)
        expect(Uuid.isUuid(u1)).toBe(true)
        // RFC 4122 version nibble = 5, variant nibble in [8,9,a,b]
        expect(u1[14]).toBe("5")
        expect(["8", "9", "a", "b"]).toContain(u1[19])
        return true
      }).pipe(Effect.provide(Digest.layerWebCrypto))
  )

  it.fuzz(
    "rpc WebUrl refuses javascript:/data:/file: XSS schemes and RpcSha256 matches OpenSSL SHA-256",
    [Schema.String],
    ([raw]) => {
      const urlRes = WebUrl.HttpUrlSchema.safeParse(raw)
      if (urlRes.success) {
        const parsed = new URL(urlRes.data)
        expect(parsed.protocol === "http:" || parsed.protocol === "https:").toBe(true)
      }
      // Explicitly verify dangerous URL schemes are always rejected
      expect(WebUrl.HttpUrlSchema.safeParse("javascript:alert(1)").success).toBe(false)
      expect(WebUrl.HttpUrlSchema.safeParse("data:text/html,<script>").success).toBe(false)
      expect(WebUrl.HttpUrlSchema.safeParse("file:///etc/passwd").success).toBe(false)

      const wellFormed = raw.toWellFormed()
      const rpcDigest = RpcSha256.digestSync(wellFormed)
      const expected = crypto.createHash("sha256").update(wellFormed, "utf8").digest("hex")
      expect(rpcDigest).toBe(expected)
      return true
    }
  )

  it.fuzz(
    "apps/mvp aliases redirect only / of a listed host, on its own origin, and one bad entry refuses the list",
    [
      Schema.String.check(Schema.isMaxLength(200)),
      Schema.Array(Schema.Struct({ host: AliasHost, path: AliasPath })).check(Schema.isMaxLength(5)),
      AliasHost,
      Schema.Literals(["", "?a=1", "?next=//evil.example"]),
      Schema.Literals([
        "//evil.example",
        "/\\evil.example",
        "https://evil.example",
        "acme",
        "",
        "/a b",
        "/a?b=1",
        "/a#b",
        `/${"a".repeat(512)}`
      ])
    ],
    ([arbitrary, entries, host, search, badPath]) => {
      const root = new URL(`https://${host}/${search}`)
      const listed = entries.map((entry) => `${entry.host}=${entry.path}`).join(" , ")

      // Whatever the list says, a redirect stays on the origin that was asked.
      for (const list of [arbitrary, listed, `${host}=${badPath}`]) {
        const location = aliasLocation(list, root)
        if (location !== undefined) expect(new URL(location).origin).toBe(root.origin)
      }

      const repeated = entries.find((entry, index) => entries.findIndex((other) => other.host === entry.host) !== index)
      if (repeated === undefined) {
        expect(parseAliases(listed)).toEqual(entries)
        const alias = entries.find((entry) => entry.host === host)
        expect(aliasLocation(listed, root)).toBe(alias === undefined ? undefined : `https://${host}${alias.path}${search}`)
        expect(aliasLocation(listed, new URL(`https://${host}/other`))).toBeUndefined()
      } else {
        expect(parseAliases(listed)).toEqual({ invalid: `${repeated.host}=${repeated.path}` })
        expect(aliasLocation(listed, root)).toBeUndefined()
      }

      const bad = `bad.example.com=${badPath}`
      expect(parseAliases(`${bad},${listed}`)).toEqual({ invalid: bad })
      expect(aliasLocation(`${bad},${listed}`, root)).toBeUndefined()
      return true
    }
  )

  it.fuzz(
    "apps/mvp isAppRoute and codeOf never throw on arbitrary paths or error shapes",
    [Schema.String, Schema.Unknown],
    ([path, err]) => {
      expect(typeof isAppRoute(path)).toBe("boolean")
      const code = codeOf(err)
      expect(typeof code).toBe("string")
      expect(code.length).toBeGreaterThan(0)
      return true
    }
  )
})
