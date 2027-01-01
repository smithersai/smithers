/**
 * The Layer 2 wire contract: one schema for the 20 methods, 22 events and 10 resources, the shared semantic
 * decoder, and the MCP, TypeScript, HTTP, SSE and webhook surfaces that project it.
 *
 * @since 1.0.0
 */

export * as Client from "./Client.ts"
export { connect, Factory, FactoryError } from "./Client.ts"
export * as Http from "./Http.ts"
export * as LocalHost from "./LocalHost.ts"
export * as Mcp from "./Mcp.ts"
export * as McpStdio from "./McpStdio.ts"
export * as Schema from "./Schema.ts"
export * as SemanticDecode from "./SemanticDecode.ts"
export * as Webhooks from "./Webhooks.ts"
export * as Wire from "./Wire.ts"
