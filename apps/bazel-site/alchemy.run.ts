import * as Effect from "effect/Effect"
import { Cloudflare, Stack } from "../site/infra/Alchemy.ts"
import { optionalHost, physicalName } from "../site/infra/Deployment.ts"

export const deployment = Effect.gen(function*() {
  return {
    name: yield* physicalName("BAZEL_SITE_WORKER_NAME", "bazel-site"),
    domain: yield* optionalHost("BAZEL_SITE_DOMAIN"),
    assets: { directory: "site" },
    compatibility: { date: "2026-11-01" },
    workersDev: true,
    observability: { enabled: true }
  }
})

export default Stack(
  "bazel-site",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function*() {
    return yield* Cloudflare.Worker("bazel-site", yield* deployment.pipe(Effect.orDie))
  })
)
