import { expect, it } from "vitest"
import { bumpEpoch, type Command, initialShardState, type Receipt, type ShardState, submit } from "../src/index.ts"

// Each pair shares one component with another key. A correct ledger needs both.
const keys = [
  { origin: "a", commandId: "x" },
  { origin: "a", commandId: "y" },
  { origin: "b", commandId: "x" }
]
const commands = [
  { _tag: "PostMessage", messageId: "m", author: "writer", body: "hello" },
  { _tag: "UpdateMessageStatus", messageId: "m", status: "posted" },
  { _tag: "UpdateMessageStatus", messageId: "m", status: "complete" }
] as const satisfies ReadonlyArray<Command>

// Finite instance of Sync.retry_after_history. Only a fresh acceptance or the
// single epoch bump can change this model. Check every other edge as a self-loop,
// so repetition of retries, conflicts and refusals needs no trace-length bound.
it("preserves the original receipt across every admission order and epoch boundary", () => {
  let histories = 0
  const explore = (shard: ShardState, receipts: ReadonlyArray<Receipt>, status?: "posted" | "complete"): void => {
    histories++
    const head = status === undefined ? 0 : status === "posted" ? 1 : 2
    const context = JSON.stringify({ epoch: shard.epoch, receipts })
    expect(shard.headSeq, context).toBe(head)
    expect(shard.log, context).toHaveLength(head)
    expect(shard.state.chat.messages[0]?.status, context).toBe(status)
    expect(Object.values(shard.receipts), context).toHaveLength(receipts.length)
    expect(Object.values(shard.receipts), context).toEqual(expect.arrayContaining([...receipts]))
    if (shard.epoch === 0) {
      const bumped = bumpEpoch(shard)
      expect(bumped, context).toStrictEqual({ ...shard, epoch: 1 })
      explore(bumped, receipts, status)
    }

    for (const { origin, commandId } of keys) {
      const prior = receipts.find((r) => r.origin === origin && r.commandId === commandId)
      for (const command of commands) {
        // Keep the fixture identity in the model, but send a fresh payload on each attempt.
        const env = { origin, commandId, command: { ...command }, epoch: shard.epoch }
        const label = JSON.stringify({ receipts, env })
        // Generation fencing precedes even an exact retry.
        const fenced = submit(shard, { ...env, epoch: 1 - shard.epoch })
        expect(fenced.state, label).toBe(shard)
        expect(fenced.result, label).toStrictEqual({ _tag: "EpochMismatch", current: shard.epoch })

        const { result, state } = submit(shard, env)
        if (prior) {
          expect(state, label).toBe(shard)
          expect(result, label).toStrictEqual(
            prior.command === command
              ? { _tag: "Duplicate", firstSeq: prior.firstSeq, count: prior.count }
              : { _tag: "Refused", reason: "idempotency_conflict" }
          )
          continue
        }
        if (
          command._tag === "UpdateMessageStatus" &&
          (status === undefined || (status === "complete" && command.status === "posted"))
        ) {
          expect(state, label).toBe(shard)
          expect(result, label).toStrictEqual({
            _tag: "Refused",
            reason: status === undefined ? "message_missing" : "terminal_status"
          })
          continue
        }
        // A repeated post or unchanged status records a zero-length receipt.
        // A later completion can occupy that same firstSeq without replacing it.
        const next = command._tag === "UpdateMessageStatus" && command.status === "complete"
          ? "complete"
          : status ?? "posted"
        const firstSeq = head + 1
        const count = next === status ? 0 : 1
        expect(result, label).toStrictEqual({ _tag: "Accepted", firstSeq, count })
        expect(state.epoch, label).toBe(shard.epoch)
        if (count === 0) {
          expect(state.log, label).toStrictEqual(shard.log)
          expect(state.state, label).toStrictEqual(shard.state)
        }
        const receipt = { origin, commandId, command, firstSeq, count }
        explore(state, [...receipts, receipt], next)
      }
    }
  }

  explore(initialShardState, [])
  // 1, 3, 18 and 48 accepted histories of lengths 0..3, with either no
  // generation change or one change in any of the length + 1 positions.
  expect(histories).toBe(1 * 2 + 3 * 3 + 18 * 4 + 48 * 5)
})
