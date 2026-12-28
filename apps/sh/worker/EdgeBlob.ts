/** Blob uploads at the edge: hash while writing to R2, and blame the side that failed. */
import { createHash } from "node:crypto"
import type { StreamingR2BucketBinding } from "./citc/index.ts"

export interface StoredBlob { readonly storedSha: string; readonly gitOid: string; readonly byteLength: number }
export type BlobUpload =
  | ({ readonly ok: true } & StoredBlob)
  | { readonly ok: false; readonly response: Response }

const refused = (error: string, tag: "HubInvalidInputError" | "HubStorageError", status: number): BlobUpload =>
  ({ ok: false, response: Response.json({ error, tag }, { status }) })
const invalid = (message: string) => refused(message, "HubInvalidInputError", 400)
/** The client did nothing wrong, so it must see a retryable failure. */
const unavailable = (cause: unknown) => refused(String(cause), "HubStorageError", 503)
const mismatch = (expected: string, actual: string) => invalid(`sha256 mismatch on put: expected ${expected}, got ${actual}`)

const gitHasher = (byteLength: number) => createHash("sha1").update(`blob ${byteLength}\0`)

export const putBufferedBlob = async (
  r2: Pick<StreamingR2BucketBinding, "put">,
  bytes: Uint8Array,
  expectedSha: string | undefined,
): Promise<BlobUpload> => {
  const storedSha = createHash("sha256").update(bytes).digest("hex")
  if (expectedSha !== undefined && expectedSha !== storedSha) return mismatch(expectedSha, storedSha)
  try {
    await r2.put(`blobs/${storedSha}`, bytes, { sha256: storedSha })
  } catch (cause) { return unavailable(cause) }
  return { ok: true, storedSha, gitOid: gitHasher(bytes.byteLength).update(bytes).digest("hex"), byteLength: bytes.byteLength }
}

/** `pipe` is workerd's `FixedLengthStream`, which R2 requires for a streamed body. */
export const putStreamedBlob = async (
  r2: Pick<StreamingR2BucketBinding, "put">,
  body: ReadableStream<Uint8Array>,
  expectedSha: string,
  declaredLength: number,
  pipe: { readonly readable: ReadableStream<Uint8Array>; readonly writable: WritableStream<Uint8Array> },
): Promise<BlobUpload> => {
  const writer = pipe.writable.getWriter()
  const reader = body.getReader()
  const sha256 = createHash("sha256")
  const git = gitHasher(declaredLength)
  let putFailure: { readonly cause: unknown } | undefined
  const put = r2.put(`blobs/${expectedSha}`, pipe.readable, { sha256: expectedSha })
    .then(() => undefined, (cause: unknown) => { putFailure = { cause } })
  // R2 can refuse without reading the rest. Waiting for the pipe to drain would then hang.
  const orRefused = (step: Promise<void>) => Promise.race([step, put.then(() => putFailure ? Promise.reject(putFailure.cause) : step)])
  // Aborting also rejects the put, so decide the outcome before calling this. An abort waits for
  // a write nobody will read, so wait for the put instead.
  const abandon = async (outcome: BlobUpload): Promise<BlobUpload> => {
    void writer.abort(new Error("Upload abandoned")).catch(() => {})
    await reader.cancel().catch(() => {})
    await put
    return outcome
  }

  let received = 0
  for (;;) {
    let next: ReadableStreamReadResult<Uint8Array>
    try { next = await reader.read() } catch (cause) { return abandon(invalid(String(cause))) }
    if (next.done) break
    if (!next.value || next.value.byteLength === 0) continue
    received += next.value.byteLength
    if (received > declaredLength) return abandon(invalid(`Content-Length mismatch: received > ${declaredLength} bytes`))
    sha256.update(next.value)
    git.update(next.value)
    if (received === declaredLength) {
      const actual = sha256.copy().digest("hex")
      if (actual !== expectedSha) return abandon(mismatch(expectedSha, actual))
    }
    try { await orRefused(writer.write(next.value)) } catch (cause) { return abandon(unavailable(putFailure?.cause ?? cause)) }
  }
  if (received !== declaredLength) return abandon(invalid(`Content-Length mismatch: expected ${declaredLength} bytes, received ${received}`))
  try { await orRefused(writer.close()) } catch (cause) { return abandon(unavailable(putFailure?.cause ?? cause)) }
  await put
  if (putFailure) return unavailable(putFailure.cause)
  return { ok: true, storedSha: expectedSha, gitOid: git.digest("hex"), byteLength: declaredLength }
}
