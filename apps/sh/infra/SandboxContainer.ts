import * as Cloudflare from "@alchemy.run/cloudflare"
import { Config, Effect, Option } from "effect"

const sandboxImage = Config.option(Config.String("SH_SANDBOX_IMAGE")).pipe(
  Config.map(
    Option.flatMap((image) => (image.trim() === "" ? Option.none() : Option.some(image.trim()))),
  ),
)

/**
 * Cloudflare Container image for smithers.sh sandboxes:
 * runs pure-Zig `sfs`/`sfsd` + `jj` + `git` + `bun` + `node` + `pnpm` + `zmuxd` + `smithers-mcp`.
 * Set `SH_SANDBOX_IMAGE` to deploy a prebuilt registry digest without local Docker builds.
 */
export class ShSandboxContainer extends Cloudflare.Container<ShSandboxContainer>()(
  "ShSandboxContainer",
  Effect.map(Effect.orDie(sandboxImage), (image) =>
    Option.isSome(image)
      ? { schedulingPolicy: "durable_object" as const, image: image.value }
      : { schedulingPolicy: "durable_object" as const, context: `${import.meta.dirname}/sandbox` },
  ),
) {}
