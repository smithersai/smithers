import * as Cloudflare from "alchemy/Cloudflare"

/**
 * Cloudflare Container image for smithers.sh sandboxes:
 * runs `zmuxd` + git + jj + node + pnpm + smithers-hub-hook + smithers-mcp.
 */
export class ShSandboxContainer extends Cloudflare.Container<ShSandboxContainer>()(
  "ShSandboxContainer",
  {
    schedulingPolicy: "durable_object",
    context: `${import.meta.dirname}/sandbox`,
  },
) {}
