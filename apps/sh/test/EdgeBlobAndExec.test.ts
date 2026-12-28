import { ScopedProcess } from "@smthrs/platform-node"
import { createHash } from "node:crypto"
import { Effect, Result, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { putBufferedBlob, putStreamedBlob } from "../worker/EdgeBlob.ts"
import { collectCommand, execTimeoutMs, MAX_EXEC_TIMEOUT_MS } from "../worker/SandboxExec.ts"

const encode = (text: string) => new TextEncoder().encode(text)
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const body = (...parts: ReadonlyArray<string>) => new ReadableStream<Uint8Array>({
  start(controller) { for (const part of parts) controller.enqueue(encode(part)); controller.close() },
})
/** A bucket that keeps an object only once its whole body arrived, as R2 does. */
const bucket = () => {
  const stored = new Map<string, Uint8Array>()
  return {
    stored,
    put: async (key: string, value: Uint8Array | ReadableStream<Uint8Array>) => {
      stored.set(key, value instanceof Uint8Array ? value : new Uint8Array(await new Response(value).arrayBuffer()))
    },
  }
}
const refusal = async (upload: Awaited<ReturnType<typeof putStreamedBlob>>) => {
  if (upload.ok) throw new Error("Expected the upload to be refused")
  const { tag } = await upload.response.json() as { tag: string }
  return [upload.response.status, tag]
}
const text = "hello blob"
const bytes = encode(text)
const sha = sha256(bytes)
const git = createHash("sha1").update("blob " + bytes.byteLength + "\0").update(bytes).digest("hex")

describe("blob uploads", () => {
  it("stores the same object and identities whether it streams or buffers", async () => {
    const [streamed, buffered] = [bucket(), bucket()]
    const stored = { ok: true, storedSha: sha, gitOid: git, byteLength: bytes.byteLength }
    expect(await putStreamedBlob(streamed, body("hello", "", " blob"), sha, bytes.byteLength, new TransformStream())).toEqual(stored)
    expect(await putBufferedBlob(buffered, bytes, undefined)).toEqual(stored)
    for (const { stored: objects } of [streamed, buffered]) expect([...objects].map(([key, value]) => [key, new TextDecoder().decode(value)])).toEqual([["blobs/" + sha, text]])
    const empty = sha256(new Uint8Array())
    expect(await putBufferedBlob(buffered, new Uint8Array(), empty)).toMatchObject({ ok: true, storedSha: empty, gitOid: "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391" })
  })

  it("blames the client for bytes that do not match what it declared, and stores nothing", async () => {
    const r2 = bucket()
    const send = (parts: ReadonlyArray<string>, expected: string, length: number) => putStreamedBlob(r2, body(...parts), expected, length, new TransformStream())
    const invalid = [400, "HubInvalidInputError"]
    expect(await refusal(await send(["hello", " blob"], "f".repeat(64), bytes.byteLength))).toEqual(invalid)
    expect(await refusal(await send(["hello"], sha, bytes.byteLength))).toEqual(invalid)
    expect(await refusal(await send([text, "!"], sha, bytes.byteLength))).toEqual(invalid)
    expect(await refusal(await putBufferedBlob(r2, bytes, "f".repeat(64)))).toEqual(invalid)
    const cut = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error("client left")) } })
    expect(await refusal(await putStreamedBlob(r2, cut, sha, bytes.byteLength, new TransformStream()))).toEqual(invalid)
    expect(r2.stored.size).toBe(0)
  })

  it("reports a storage failure as retryable at once, even when storage never reads the body", async () => {
    const unread = { put: () => Promise.reject(new Error("R2 internal error")) }
    const halfway = { put: async (_key: string, value: Uint8Array | ReadableStream<Uint8Array>) => {
      if (value instanceof ReadableStream) await value.getReader().read()
      throw new Error("R2 internal error")
    } }
    const unavailable = [503, "HubStorageError"]
    for (const r2 of [unread, halfway]) {
      expect(await refusal(await putStreamedBlob(r2, body("hello", " blob"), sha, bytes.byteLength, new TransformStream()))).toEqual(unavailable)
      expect(await refusal(await putBufferedBlob(r2, bytes, sha))).toEqual(unavailable)
    }
  }, 5_000)
})

describe("command limits", () => {
  const shell = (command: string, options: { readonly timeoutMs: number; readonly maxOutputBytes?: number }) =>
    Effect.runPromise(Effect.result(Effect.scoped(Effect.gen(function* () {
      const child = yield* ScopedProcess.spawn({ command: "/bin/sh", args: ["-c", command] })
      const result = yield* Effect.result(collectCommand({
        stdout: child.stdout, stderr: child.stderr, exitCode: ScopedProcess.status(child).pipe(Effect.map((status) => status.code ?? 1)),
      }, { ...options, startedAt: Date.now() }))
      return { pid: Number(child.pid), result }
    }))))
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

  it("never reads a missing or malformed limit as unlimited", () => {
    expect([execTimeoutMs(undefined), execTimeoutMs(undefined, 15_000), execTimeoutMs("60000", 15_000), execTimeoutMs(Number.NaN), execTimeoutMs(Number.POSITIVE_INFINITY)])
      .toEqual([MAX_EXEC_TIMEOUT_MS, 15_000, 15_000, MAX_EXEC_TIMEOUT_MS, MAX_EXEC_TIMEOUT_MS])
    expect([execTimeoutMs(1500.9), execTimeoutMs(0), execTimeoutMs(-5), execTimeoutMs(1e12)]).toEqual([1500, 1, 1, MAX_EXEC_TIMEOUT_MS])
  })

  it("fails with exec_timeout at the limit, and closing the scope ends the process", async () => {
    const started = Date.now()
    const ran = await shell("echo started; exec sleep 30", { timeoutMs: 300 })
    if (Result.isFailure(ran)) throw new Error("The shell did not start")
    expect(ran.success.result).toMatchObject({ failure: { _tag: "HubTransportError", status: 504, code: "exec_timeout" } })
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(alive(ran.success.pid)).toBe(false)
  })

  it("marks output it cut, on either stream, and lets the command finish", async () => {
    const output = async (command: string) => {
      const ran = await shell(command, { timeoutMs: 20_000, maxOutputBytes: 8 })
      if (Result.isFailure(ran) || Result.isFailure(ran.success.result)) throw new Error("The command did not finish")
      const { durationMs: _, ...rest } = ran.success.result.success
      return rest
    }
    expect(await output("printf 12345678; exit 3")).toEqual({ exitCode: 3, output: "12345678" })
    expect(await output("printf 123456789")).toEqual({ exitCode: 0, output: "12345678", truncated: true })
    expect(await output("printf ok; printf 123456789 >&2")).toEqual({ exitCode: 0, output: "ok12345678", truncated: true })
    expect(await output("head -c 1000000 /dev/zero | tr '\\0' x")).toEqual({ exitCode: 0, output: "xxxxxxxx", truncated: true })
  })

  it("does not report a broken output stream as a complete result", async () => {
    const result = await Effect.runPromise(Effect.result(collectCommand({
      stdout: Stream.make(encode("part")).pipe(Stream.concat(Stream.fail(new Error("container went away")))),
      stderr: Stream.empty, exitCode: Effect.succeed(0),
    }, { timeoutMs: 1000, startedAt: Date.now() })))
    expect(result).toMatchObject({ failure: { _tag: "HubTransportError", status: 503, code: "exec_output_failed" } })
  })
})
