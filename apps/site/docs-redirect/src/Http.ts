import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { UpstreamUnreachable } from "./Failures"

/*
 * Outbound HTTP: where `fetch` enters this Worker's Effects.
 *
 * `Transport` is the one service that performs `fetch`. The pass-through
 * origin is reached through it, so a test injects a transport instead of
 * patching `globalThis.fetch`, and the live layer resolves `globalThis.fetch`
 * at call time.
 *
 * Interruption is cancellation: `Effect.tryPromise` hands the fiber's
 * AbortSignal to `fetch`, so a client that disconnects aborts the socket
 * instead of leaking it.
 *
 * A redirect is never followed, whatever the caller or its Request asked for.
 * A forwarded request carries the caller's credentials, and a followed
 * redirect forwards them to whatever host a Location names. A 3xx comes back
 * as the answer, so an origin's own redirect reaches the browser unchanged.
 * `manual`, not `error`: workerd throws on `error` before the request is sent.
 */

type FetchInput = Request | string | URL

export interface TransportShape {
  readonly fetch: (seam: string, input: FetchInput, init?: RequestInit) => Effect.Effect<Response, UpstreamUnreachable>
}

export class Transport extends Context.Service<Transport, TransportShape>()("smithers-docs-redirect/Transport") {}

type FetchImplementation = (input: FetchInput, init?: RequestInit) => Promise<Response>

const combineSignals = (incoming: AbortSignal | null | undefined, own: AbortSignal): AbortSignal =>
  incoming == null ? own : AbortSignal.any([incoming, own])

/** A transport over one `fetch` implementation; the fiber's signal is joined to the caller's. */
export const transportFrom = (fetchImpl: FetchImplementation): TransportShape => ({
  fetch: (seam, input, init) =>
    Effect.suspend(() => {
      const incoming = init?.signal ?? (input instanceof Request ? input.signal : undefined)
      // A caller whose signal is already aborted gets the refusal `fetch`
      // would give it, without a request ever leaving.
      if (incoming?.aborted === true) {
        return Effect.fail(new UpstreamUnreachable({ seam, cause: incoming.reason ?? new DOMException("The operation was aborted.", "AbortError") }))
      }
      return Effect.tryPromise({
        try: (signal) => fetchImpl(input, { ...init, redirect: "manual", signal: combineSignals(incoming, signal) }),
        catch: (cause) => new UpstreamUnreachable({ seam, cause })
      })
    })
})

/** The deployed transport: the platform `fetch`, looked up per call. */
export const TransportLive: Layer.Layer<Transport> = Layer.succeed(Transport, transportFrom((input, init) => globalThis.fetch(input, init)))
