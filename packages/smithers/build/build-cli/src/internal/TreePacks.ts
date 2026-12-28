/**
 * Bounded transfers for wide directory outputs. The pack contains only a
 * sequence of length-prefixed file bodies, in ascending whole-file digest
 * order. All paths, permissions and expected identities stay in the original
 * manifest. No archive extraction or decompression is involved.
 *
 * @since 1.0.0
 */

import { createHash } from "node:crypto"

const maxPacks = 16
const packBytes = 8 * 1024 * 1024
const prefix = 4
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

/** Restrict both disk fan-out and the number of files a single entry can restore.
 * @category limits
 * @since 1.0.0
 */
export const maxFiles = 4096

/** Writes at most one pack buffer and one verified input buffer at a time.
 * @category artifacts
 * @since 1.0.0
 */
export const pack = async (
  digests: Array<string>,
  read: (digest: string, maximum: number) => Promise<Buffer>,
  save: (digest: string, body: Buffer) => Promise<void>
): Promise<Array<string> | undefined> => {
  const result: Array<string> = []
  const buffer = Buffer.alloc(packBytes)
  let end = 0
  const flush = async () => {
    const bytes = buffer.subarray(0, end)
    const digest = hash(bytes)
    await save(digest, bytes)
    result.push(digest)
    end = 0
  }
  for (const digest of digests.sort()) {
    const file = await read(digest, packBytes - prefix)
    if (end + prefix + file.length > packBytes) {
      await flush()
      if (result.length === maxPacks) return undefined
    }
    end = buffer.writeUInt32BE(file.length, end)
    end += file.copy(buffer, end)
  }
  await flush()
  return result
}

/** Validates the complete reference list before the first transfer.
 * @category artifacts
 * @since 1.0.0
 */
export const valid = (value: unknown): value is Array<string> =>
  Array.isArray(value) && value.length > 0 && value.length <= maxPacks &&
  new Set(value).size === value.length &&
  value.every((digest) => typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest))

/** Reads one verified pack under a work permit. Each slice must match the
 * next original digest, including files already present on the reader.
 * @category artifacts
 * @since 1.0.0
 */
export const unpack = async (
  bytes: Buffer,
  digests: ReadonlyArray<string>,
  cursor: number,
  save: (digest: string, file: Buffer) => Promise<void>
): Promise<number> => {
  if (bytes.length < prefix || bytes.length > packBytes) return -1
  let offset = 0
  while (offset < bytes.length) {
    const digest = digests[cursor++]
    if (digest === undefined || bytes.length - offset < prefix) return -1
    const length = bytes.readUInt32BE(offset)
    offset += prefix
    if (length > bytes.length - offset) return -1
    const file = bytes.subarray(offset, offset + length)
    if (hash(file) !== digest) return -1
    await save(digest, file)
    offset += length
  }
  return cursor
}
