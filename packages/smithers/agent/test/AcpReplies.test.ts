import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import { assert, describe, it } from "vitest"
import * as Acp from "../src/Acp.ts"

/** A client whose agent answers each request with the given lines and keeps its output open. */
const scripted = (
  replies: (id: number) => ReadonlyArray<unknown>,
  onUpdate: Acp.Options["onUpdate"] = () => Effect.void
) =>
  Effect.gen(function*() {
    const lines = yield* Queue.unbounded<string>()
    const transport: Acp.Transport = {
      incoming: Stream.fromQueue(lines),
      send: (line) => {
        const { id } = JSON.parse(line) as { readonly id: number }
        return Queue.offerAll(lines, replies(id).map((reply) => JSON.stringify(reply))).pipe(Effect.asVoid)
      }
    }
    return yield* Acp.make(transport, { onUpdate })
  })

const session = (id: number, sessionId: string) => ({ jsonrpc: "2.0", id, result: { sessionId } })

describe("Acp replies", () => {
  it("reads null models as absent", () =>
    Effect.gen(function*() {
      const client = yield* scripted((id) => [{ jsonrpc: "2.0", id, result: { sessionId: "s1", models: null } }])
      assert.strictEqual(yield* client.newSession("/work"), "s1")
      assert.isTrue(Option.isNone(yield* client.currentModel("s1")))
    }).pipe(Effect.scoped, Effect.runPromise))

  it("reads null _meta as absent", () =>
    Effect.gen(function*() {
      const client = yield* scripted((id) => [{ jsonrpc: "2.0", id, result: { protocolVersion: 1, _meta: null } }])
      assert.deepStrictEqual(yield* client.initialize, { protocolVersion: 1, loadSession: false, steering: false })
    }).pipe(Effect.scoped, Effect.runPromise))

  it("fails the request a malformed reply names, and keeps serving", () =>
    Effect.gen(function*() {
      // The late valid reply makes a client that drops the malformed one fail here at once instead of hanging.
      const client = yield* scripted((id) =>
        id === 0
          ? [
            "not a message",
            { jsonrpc: "2.0", id: 99, error: { message: "failed" } },
            { jsonrpc: "2.0", id, error: { message: "failed" } },
            session(id, "late")
          ]
          : [session(id, "s2")]
      )
      const error = yield* Effect.flip(client.newSession("/work"))
      assert.strictEqual(error.code, "protocol")
      assert.strictEqual(error.method, "session/new")
      assert.strictEqual(yield* client.newSession("/work"), "s2")
    }).pipe(Effect.scoped, Effect.runPromise))

  it("leaves another pending request untouched when one reply is malformed", () =>
    Effect.gen(function*() {
      const client = yield* scripted((id) =>
        id === 0 ? [] : [
          { jsonrpc: "2.0", id, error: { code: "bad" } },
          session(0, "first"),
          session(id, "late")
        ]
      )
      const open = client.newSession("/work").pipe(Effect.catch((error) => Effect.succeed(error.code)))
      const results = yield* Effect.all([open, open], { concurrency: 2 })
      assert.sameMembers(results, ["first", "protocol"])
    }).pipe(Effect.scoped, Effect.runPromise))

  it("does not take a malformed agent request for a reply", () =>
    Effect.gen(function*() {
      const client = yield* scripted((id) => [{ jsonrpc: "2.0", id, method: 7 }, session(id, "s1")])
      assert.strictEqual(yield* client.newSession("/work"), "s1")
    }).pipe(Effect.scoped, Effect.runPromise))

  it("can fork steering from an update while the prompt is pending", () =>
    Effect.gen(function*() {
      const accepted = yield* Deferred.make<boolean, Acp.AcpError>()
      const client: Acp.Client = yield* scripted(
        (id) =>
          id === 0
            ? [{
              jsonrpc: "2.0",
              method: "session/update",
              params: { sessionId: "s1", update: { sessionUpdate: "plan" } }
            }]
            : [
              { jsonrpc: "2.0", id, result: { outcome: "injected" } },
              { jsonrpc: "2.0", id: 0, result: { stopReason: "end_turn" } }
            ],
        ({ sessionId }) =>
          Deferred.complete(accepted, client.steer(sessionId, "continue")).pipe(Effect.forkChild, Effect.asVoid)
      )
      assert.strictEqual(yield* client.prompt("s1", "plan"), "end_turn")
      assert.isTrue(yield* Deferred.await(accepted))
    }).pipe(Effect.scoped, Effect.runPromise))

  it("still reports a well-formed error reply as remote", () =>
    Effect.gen(function*() {
      const client = yield* scripted((id) => [{ jsonrpc: "2.0", id, error: { code: -32000, message: "failed" } }])
      assert.strictEqual((yield* Effect.flip(client.newSession("/work"))).code, "remote")
    }).pipe(Effect.scoped, Effect.runPromise))
})
