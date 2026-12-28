import { chatApiProxy } from "./ChatApiProxy.ts"

export { isRepositoryMcpRoute } from "../../mvp/src/features/mcp/contract.ts"

/** ChatApi owns repo authorization, OAuth discovery, consent and token management. */
export const forwardRepositoryMcp = chatApiProxy("repository_mcp", "Repository MCP is unavailable.")
