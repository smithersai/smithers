import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Alchemy from "alchemy"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const hostname = Schema.String.check(
  Schema.isPattern(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)
)
const workerName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/)
)

export const deployment = Effect.gen(function*() {
  const name = yield* Config.schema(workerName, "TREES_SITE_WORKER_NAME").pipe(
    Config.withDefault("smithers-trees")
  )
  const domain = yield* Config.option(Config.schema(hostname, "TREES_SITE_DOMAIN")).pipe(
    Config.map(Option.getOrUndefined)
  )
  return {
    name,
    // Keep existing links and deployments using the original hostname working.
    domain: domain === "grovefs.org" || domain === "trees.smithers.sh"
      ? { name: "grovefs.org", aliases: ["www.grovefs.org", "trees.smithers.sh"] }
      : domain,
    main: "worker.mjs",
    env: {
      GROVE_SESSIONS: Cloudflare.DurableObject("GroveSession"),
      MCP_LIMIT: Cloudflare.RateLimit("MCP_LIMIT", { namespaceId: 71031, simple: { limit: 240, period: 60 } }),
      SESSION_LIMIT: Cloudflare.RateLimit("SESSION_LIMIT", { namespaceId: 71032, simple: { limit: 30, period: 60 } })
    },
    assets: { directory: "dist" },
    compatibility: { date: "2026-11-01" },
    workersDev: true,
    observability: { enabled: true }
  }
})

export default Alchemy.Stack(
  "smithers-trees",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function*() {
    return yield* Cloudflare.Worker("smithers-trees", yield* deployment.pipe(Effect.orDie))
  })
)
