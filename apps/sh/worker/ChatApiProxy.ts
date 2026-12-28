import { Effect, Metric, Result } from "effect"
import type { AuthUpstreamFetcher } from "./Auth.ts"
import { requestIdOf } from "./RequestId.ts"

/** Both features preserve the original request, streamed response and upstream authentication boundary. */
export const chatApiProxy = (feature: "waitlist" | "repository_mcp", unavailableMessage: string) => {
  const forwardedRequests = Metric.counter(`smithers_sh_${feature}_requests`, { incremental: true })
  const operation = `sh_api.${feature}_proxy`
  return (
    request: Request,
    upstream: AuthUpstreamFetcher | undefined,
    source: "site" | "sandbox" = "site",
  ): Effect.Effect<Response> =>
    Effect.gen(function* () {
      const requestId = requestIdOf(request)
      const started = Date.now()
      const unavailable = () => new Response(
        JSON.stringify({ error: `${feature}_unavailable`, message: unavailableMessage, requestId }),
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
      yield* (response.status >= 500 ? Effect.logWarning : Effect.logInfo)(operation).pipe(
        Effect.annotateLogs({ requestId, outcome, status: response.status, durationMs: Date.now() - started }),
      )
      return response
    }).pipe(Effect.withSpan(operation))
}
