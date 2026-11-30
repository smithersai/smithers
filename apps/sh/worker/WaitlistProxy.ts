import { Effect, Metric, Result } from "effect"
import { WAITLIST_JOIN_ROUTE } from "../../mvp/src/features/waitlist/contract.ts"
import type { AuthUpstreamFetcher } from "./Auth.ts"
import { requestIdOf } from "./RequestId.ts"

export const isWaitlistJoin = (request: Request): boolean =>
  new URL(request.url).pathname === WAITLIST_JOIN_ROUTE

const forwardedRequests = Metric.counter("smithers_sh_waitlist_requests", { incremental: true })

/** Admission, authentication, persistence and deduplication belong to the hosted waitlist. */
export const forwardWaitlistJoin = (
  request: Request,
  upstream: AuthUpstreamFetcher | undefined,
  source: "site" | "sandbox" = "site",
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    const requestId = requestIdOf(request)
    const started = Date.now()
    const unavailable = () => new Response(
      JSON.stringify({ error: "waitlist_unavailable", message: "Repository waitlist is unavailable.", requestId }),
      { status: 503, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-smithers-request-id": requestId } },
    )
    let response: Response
    let outcome: "forwarded" | "binding_absent" | "transport_failed" | "sandbox_refused"
    if (source === "sandbox") {
      response = new Response(null, { status: 403, headers: { "cache-control": "no-store", "x-smithers-request-id": requestId } })
      outcome = "sandbox_refused"
    } else if (!upstream) {
      response = unavailable()
      outcome = "binding_absent"
    } else {
      const headers = new Headers(request.headers)
      headers.set("x-smithers-request-id", requestId)
      const result = yield* Effect.result(Effect.tryPromise({
        try: () => upstream.fetch(new Request(request, { headers })),
        catch: () => "transport_failed" as const,
      }))
      if (Result.isFailure(result)) {
        response = unavailable()
        outcome = "transport_failed"
      } else {
        const headers = new Headers(result.success.headers)
        headers.set("x-smithers-request-id", requestId)
        response = new Response(result.success.body, {
          status: result.success.status,
          statusText: result.success.statusText,
          headers,
        })
        outcome = "forwarded"
      }
    }
    yield* Metric.update(Metric.withAttributes(forwardedRequests, { outcome }), 1)
    yield* (response.status >= 500 ? Effect.logWarning : Effect.logInfo)("sh_api.waitlist_proxy").pipe(
      Effect.annotateLogs({ requestId, outcome, status: response.status, durationMs: Date.now() - started }),
    )
    return response
  }).pipe(Effect.withSpan("sh_api.waitlist_proxy"))
