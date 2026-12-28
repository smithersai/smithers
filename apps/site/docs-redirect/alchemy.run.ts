import * as Effect from "effect/Effect"
import { Cloudflare, Stack } from "../infra/Alchemy.ts"
import { deployedStudio, deployment } from "./src/deploymentConfig.ts"

export { deployedStudio, deployment }
export default Stack(
  "smithers-docs-redirect",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function*() {
    const config = yield* deployment.pipe(Effect.orDie)
    const env = (yield* deployedStudio.pipe(Effect.orDie))
      ? { ...config.env, FLOWS_STUDIO: yield* Cloudflare.Worker.ref("patterns-site", { stack: "patterns-site" }) }
      : config.env
    return yield* Cloudflare.Worker("smithers-docs-redirect", { ...config, env })
  })
)
