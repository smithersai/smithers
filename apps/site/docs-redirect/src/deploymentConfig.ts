import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import { optionalHost, physicalName } from "../../infra/Deployment.ts"
import { DOCS_REDIRECTS } from "./docsRedirectMap.ts"

export const deployment = Effect.gen(function*() {
  const name = yield* physicalName("DOCS_REDIRECT_WORKER_NAME", "smithers-docs-redirect")
  const zone = yield* optionalHost("DOCS_REDIRECT_ZONE")
  const env: Record<string, string> = zone === undefined ? {} : { DOCS_REDIRECT_ZONE: zone }
  return {
    name,
    main: "src/worker.ts",
    compatibility: { date: "2026-08-01", flags: ["nodejs_compat"] },
    workersDev: false,
    observability: { enabled: true },
    routes: zone === undefined ? [] : Array.from(DOCS_REDIRECTS.keys(), slug => ({ pattern: `${slug}.${zone}/*`, zoneName: zone })),
    env
  }
})

/** Whether the flows host serves the Flows site. */
export const flowsStudio = Config.Boolean("FLOWS_STUDIO_ENABLED")

/**
 * {@link flowsStudio} for one deploy. A deploy that claims a zone must say:
 * a default of off would replace the live Flows site with redirects.
 */
export const deployedStudio = Effect.gen(function*() {
  const zone = yield* optionalHost("DOCS_REDIRECT_ZONE")
  return zone === undefined ? false : yield* flowsStudio
})
