/**
 * Signing identity shared by factory readers and workers. Opening the line
 * checks the same key as executing a job, before loading the worker runtime.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { randomBytes, randomUUID } from "node:crypto"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { decodeStrict, sha256Hex, type SigningKey } from "../chain/index.ts"

const StoredKey = Schema.Struct({ keyId: Schema.NonEmptyString, secret: Schema.String.check(Schema.isMinLength(64)) })
const decodeKey = decodeStrict(Schema.fromJsonString(StoredKey))

/**
 * The line's proof signing key for its issuer: made once from 32 random bytes and kept in a file only the host's
 * user can read, so every later job of the line signs and verifies with the same key. Two jobs making it at once
 * keep whichever was linked first. Fails when the key cannot be read, made or decoded; never answers a new key for a
 * line that has one.
 *
 * @category signing
 * @since 1.0.0
 * @throws {never}
 */
export const signingKeyOf = (
  context: { readonly stateDir: string; readonly issuer: string }
): Effect.Effect<SigningKey, string> =>
  Effect.try({
    try: () => {
      const directory = Path.join(context.stateDir, "keys")
      const file = Path.join(directory, "proof-signing.json")
      if (!Fs.existsSync(file)) {
        Fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
        const secret = randomBytes(32).toString("hex")
        const temporary = `${file}.${randomUUID()}.tmp`
        Fs.writeFileSync(temporary, JSON.stringify({ keyId: `proof-key-${sha256Hex(secret).slice(0, 24)}`, secret }), {
          mode: 0o600,
          flag: "wx"
        })
        try {
          Fs.linkSync(temporary, file)
        } catch (cause) {
          if (!(cause instanceof Error && "code" in cause && cause.code === "EEXIST")) throw cause
        } finally {
          Fs.rmSync(temporary, { force: true })
        }
      }
      const stored = decodeKey(Fs.readFileSync(file, "utf8"))
      if (!stored.ok) throw new Error("the line's signing key is unreadable")
      return { issuer: context.issuer, ...stored.value }
    },
    catch: (cause) => `signing_key:${cause instanceof Error ? cause.message : String(cause)}`
  })
