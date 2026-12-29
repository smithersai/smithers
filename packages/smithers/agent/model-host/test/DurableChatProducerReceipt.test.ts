import { AgentTurnJournal } from "@smthrs/rpc"
import { Effect, Fiber } from "effect"
import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { type DurableChatGrant, DurableChatProducer } from "../src/DurableChatProducer.ts"

const runId = "run-1"
const legId = "leg-1"
const callbackBaseUrl = "http://127.0.0.1:4000/"
const grant: DurableChatGrant = {
  turnId: "turn-1",
  ownerId: 1,
  runId,
  legId,
  generation: 1,
  token: "t".repeat(32),
  cursor: { version: 1, runId, legId, batch: 0, position: 0, hash: "0".repeat(64) },
  expiresAt: "2099-01-01T00:00:00.000Z",
  request: { runId, instructions: "", messages: [] },
  producerBaseUrl: callbackBaseUrl
}
const result = { context: [], candidates: [], model: "model-1", durationMs: 0 }

/** A receipt with the right hash for the sent frame, returning that frame `copies` times. */
const receipt = (body: string, copies: number): Response => {
  const { expected, frames } = JSON.parse(body)
  const batch = {
    version: 1 as const,
    runId,
    legId,
    batch: expected.batch + 1,
    from: expected.position + 1,
    previousHash: expected.hash,
    frames
  }
  const hash = createHash("sha256")
    .update(AgentTurnJournal.agentTurnJournalDigestInput("batch", batch))
    .digest("hex")
  return Response.json({
    status: "committed",
    batch: { ...batch, hash, frames: Array.from({ length: copies }, () => frames[0]) },
    cursor: { version: 1, runId, legId, batch: batch.batch, position: expected.position + copies, hash }
  })
}

const recordingProducer = (copies: number) => {
  const bodies: Array<string> = []
  const producer = new DurableChatProducer(callbackBaseUrl, grant, async (_url, init) => {
    const body = String(init?.body)
    bodies.push(body)
    return receipt(body, copies)
  })
  return { producer, expected: () => bodies.map((body) => JSON.parse(body).expected) }
}

test("a matching receipt advances the cursor by one frame", async () => {
  const { expected, producer } = recordingProducer(1)
  await Effect.runPromise(producer.writePreflight("started", result))
  await Effect.runPromise(producer.writePreflight("completed", result))
  expect(expected()).toMatchObject([{ batch: 0, position: 0 }, { batch: 1, position: 1 }])
})

test("a receipt with an extra frame is refused and leaves the cursor unchanged", async () => {
  const { expected, producer } = recordingProducer(2)
  const first = await Effect.runPromise(Effect.flip(producer.writePreflight("started", result)))
  const second = await Effect.runPromise(Effect.flip(producer.writePreflight("started", result)))
  expect(first._tag).toBe("ReceiptMismatch")
  expect(second._tag).toBe("ReceiptMismatch")
  expect(expected()).toEqual([grant.cursor, grant.cursor])
})

test("cancelling a write while its receipt is stalled closes the request", async () => {
  const signals: Array<AbortSignal> = []
  let startReading = () => {}
  const reading = new Promise<void>((resolve) => {
    startReading = resolve
  })
  const producer = new DurableChatProducer(callbackBaseUrl, grant, async (_url, init) => {
    if (init?.signal) signals.push(init.signal)
    // With no buffering, the first pull means the receipt read has begun.
    return new Response(
      new ReadableStream<Uint8Array>({
        pull: () => {
          startReading()
          return new Promise<void>(() => {})
        }
      }, { highWaterMark: 0 })
    )
  })
  const fiber = Effect.runFork(producer.writePreflight("started", result))
  await reading
  expect(signals.map((signal) => signal.aborted)).toEqual([false])
  await Effect.runPromise(Fiber.interrupt(fiber))
  expect(signals.map((signal) => signal.aborted)).toEqual([true])
})

// The deadline path is covered by CallbackDeadline.test.ts.
