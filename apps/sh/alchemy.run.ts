/**
 * Alchemy stack for smithers.sh (`apps/sh`).
 * Deploys the Vite + @effect/ui SPA alongside the Cloudflare Worker + Sandbox Container.
 */
import * as Alchemy from "alchemy"
import * as Cloudflare from "alchemy/Cloudflare"
import { Effect, Layer } from "effect"
import { ShSandboxContainer } from "./infra/SandboxContainer.ts"

const state = Layer.unwrap(
  Effect.gen(function* () {
    const dev = yield* Alchemy.ALCHEMY_DEV
    return dev ? Alchemy.localState() : Cloudflare.state()
  }),
).pipe(Layer.orDie)

export default Alchemy.Stack(
  "smithers-sh",
  { providers: Cloudflare.providers(), state },
  Effect.gen(function* () {
    const site = yield* Cloudflare.Website.Vite("smithers-sh", {
      main: "worker/index.ts",
      compatibility: { date: "2026-10-01", flags: ["enable_request_signal"] },
      assets: { notFoundHandling: "single-page-application", runWorkerFirst: true },
      bindings: {
        SANDBOX_CONTAINER: ShSandboxContainer,
      },
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: true, persist: true },
        traces: { enabled: true, persist: true },
      },
    })
    return { url: site.url }
  }),
)
