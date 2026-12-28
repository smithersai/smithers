/** Bounded newline framing for the remote MCP bridge.
 * @since 1.0.0
 */

import { type Readable, Writable } from "node:stream"
import * as CliError from "../CliError.ts"

/** The longest frame the bridge carries, in either direction.
 * @since 1.0.0
 * @category constants
 */
export const MAX_FRAME_BYTES = 10 * 1024 * 1024

/** The text of `response`, or `undefined` once it passes `limit` bytes: the rest is never read.
 * @since 1.0.0
 * @category utilities
 */
export const readBounded = async (response: Response, limit: number): Promise<string | undefined> => {
  const chunks: Array<Uint8Array> = []
  let size = 0
  // Leaving the loop early cancels the body.
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size > limit) return undefined
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString("utf8")
}

/** Wait for the actual write, including any failure after backpressure.
 * @since 1.0.0
 * @category utilities
 */
export const writeLine = (output: Writable, line: string): Promise<void> =>
  new Promise((resolve, reject) => {
    // The host may abort while this write is still pending. Its error event
    // follows the callback and must still be observed after bridge cleanup.
    output.once("error", reject)
    try {
      output.write(`${line}\n`, (err) => {
        if (err) {
          reject(err)
          setImmediate(() => output.off("error", reject))
        } else {
          output.off("error", reject)
          resolve()
        }
      })
    } catch (error) {
      output.off("error", reject)
      reject(error)
    }
  })

/** Process one frame at a time without taking ownership of the host's streams.
 * @since 1.0.0
 * @category utilities
 */
export const forwardFrames = (
  input: Readable,
  output: Writable,
  handleFrame: (frame: string, signal: AbortSignal) => Promise<void>,
  signal?: AbortSignal
): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted || input.closed) return resolve()
    const request = new AbortController()
    const forward = (frame: string) => handleFrame(frame, request.signal)
    let pending = Buffer.alloc(0)
    let size = 0
    const consume = async (chunk: Buffer) => {
      let start = 0
      while (start < chunk.length && !sink.destroyed) {
        const newline = chunk.indexOf(10, start)
        const end = newline < 0 ? chunk.length : newline
        const length = size + end - start
        if (length > MAX_FRAME_BYTES) {
          throw new CliError.Refused({
            fault: "user",
            code: "mcp_input_too_large",
            message: "MCP stdio input exceeds 10 MiB buffer limit"
          })
        }
        if (size === 0 && newline >= 0) {
          await forward(chunk.toString("utf8", start, end))
        } else {
          if (length > pending.length) {
            const next = Buffer.alloc(Math.min(MAX_FRAME_BYTES, Math.max(length, pending.length * 2)))
            pending.copy(next, 0, 0, size)
            pending = next
          }
          chunk.copy(pending, size, start, end)
          size = length
          if (newline < 0) return
          await forward(pending.toString("utf8", 0, size))
          size = 0
        }
        start = end + 1
      }
    }
    // pipe pauses the source once this queue fills. A single larger read is
    // scanned lazily, so even a batch of tiny frames creates only one request at a time.
    const sink = new Writable({
      highWaterMark: 64 * 1024,
      write(chunk: Buffer, _encoding, done) {
        consume(chunk).then(() => done(), done)
      },
      final(done) {
        forward(pending.toString("utf8", 0, size)).then(() => done(), done)
      }
    })
    const cleanup = () => {
      input.unpipe(sink)
      sink.destroy()
      request.abort()
      input.off("close", inputClosed)
      input.off("error", fail)
      output.off("error", fail)
      output.off("close", closed)
      signal?.removeEventListener("abort", stop)
    }
    const stop = () => {
      cleanup()
      resolve()
    }
    const fail = (error: Error) => {
      cleanup()
      reject(error)
    }
    const inputClosed = () => {
      // A normal EOF still has to flush queued requests and the final tail.
      if (!input.readableEnded) stop()
    }
    const closed = () =>
      fail(
        new CliError.Refused({
          fault: "dependency",
          code: "mcp_output_closed",
          message: "MCP stdio output closed"
        })
      )
    sink.once("error", fail)
    sink.once("finish", stop)
    input.on("close", inputClosed)
    input.on("error", fail)
    output.on("error", fail)
    output.on("close", closed)
    signal?.addEventListener("abort", stop, { once: true })
    input.pipe(sink)
  })
