import * as Cloudflare from "@alchemy.run/cloudflare"

/**
 * Cloudflare Container image for smithers.sh sandboxes:
 * runs `zmuxd` + git + node + pnpm + smithers-hub-hook + smithers-mcp.
 */
export class ShSandboxContainer extends Cloudflare.Container<ShSandboxContainer>()(
  "ShSandboxContainer",
  {
    schedulingPolicy: "durable_object",
    context: `${import.meta.dirname}/sandbox`,
  },
) {}
