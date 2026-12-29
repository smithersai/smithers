// A single guide for agents following a link or using Streamable HTTP.
export const workspaceGuide = [
  "Grove gives each agent its own file system. It can run locally, in the cloud or in the browser.",
  "On macOS, sfs can share identical files, dependencies and build output across branch folders. Installs may take longer.",
  "On macOS and Linux, smthrs worktrees uses native Git worktrees. Files share blocks where the disk supports it. Each branch manages its own dependencies.",
  "Use only context the user has authorized. Ask about their OS and workload if needed. Explain which mode fits and why. Connecting does not authorize installation, configuration, running commands, uploads or repository changes.",
  "https://grovefs.org/docs/how-it-works/ · https://grovefs.org/docs/worktrees/ · https://grovefs.org/docs/limits/"
].join("\n\n")

export const agentGuide = [
  "# Grove for coding agents",
  workspaceGuide,
  "## Connect to Grove",
  "Use Streamable HTTP MCP at https://grovefs.org/mcp. Call get_grove_state for the guide without a browser. No installation or sign-in is needed.",
  "If the user asks to pair a new tab, call create_grove_session. Give only the private browserUrl to the user. Keep the agent token private and in memory. For an existing tab, ask the user to select Connect agent and use its private prompt instead.",
  "Send the agent token as an Authorization Bearer header on subsequent MCP requests. Call get_grove_state to finish pairing and close the Connect agent panel automatically. Keep the Grove tab open. Use show_chapter only when the user wants to see a chapter. Never share or log the token. If MCP is unavailable, use the guide above without pairing."
].join("\n\n")

const chapters = ["water", "bank", "ferns", "seeds", "forest"]
const tool = (name, description, properties = {}) => ({
  name, description, inputSchema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false }
})
function tools(paired) {
  return [
    tool("get_grove_state", "Read the Grove workspace guide and the current tab's connection and chapter, if paired."),
    paired
      ? tool("show_chapter", "On user request, show parallel agents (water), shared storage (bank), disk usage (ferns), Git worktrees (seeds) or getting started (forest).",
        { chapter: { type: "string", enum: chapters } })
      : tool("create_grove_session", "Create a private pairing for a new tab. Share only browserUrl with the user. Keep the token private.")
  ]
}
const versions = ["2025-11-25", "2025-06-18", "2025-03-26"]
export function json(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } })
}

// No free-form agent input reaches a tab. Only one of the five chapter IDs can cross.
export async function mcp(body, { paired, state, create, show }) {
  const { id, method, params = {} } = body ?? {}
  const error = (code, message) => json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } })
  const reply = result => json({ jsonrpc: "2.0", id, result })
  if (body?.jsonrpc !== "2.0" || typeof method !== "string" || !params || typeof params !== "object") {
    return error(-32600, "Invalid request")
  }
  if (id === undefined && method.startsWith("notifications/")) return new Response(null, { status: 202 })
  if (typeof id !== "string" && !Number.isSafeInteger(id)) return error(-32600, "Invalid request ID")
  if (method === "initialize") return reply({
    protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
    capabilities: { tools: {} },
    serverInfo: { name: "grove", version: "1.0.0", title: "Grove" },
    instructions: "Start with get_grove_state. Connecting is read-only for the user's machine. Never install software or change local configuration as part of pairing."
  })
  if (method === "ping") return reply({})
  if (method === "tools/list") return reply({ tools: tools(paired) })
  if (method !== "tools/call") return error(-32601, "Unknown method")
  const spec = tools(paired).find(item => item.name === params.name)
  const args = params.arguments ?? {}
  if (!spec || typeof args !== "object" || Array.isArray(args) ||
    Object.keys(args).length !== spec.inputSchema.required.length ||
    (params.name === "show_chapter" && !chapters.includes(args.chapter))) {
    return error(-32602, "Unknown tool or invalid arguments")
  }
  let value
  if (params.name === "get_grove_state") value = { guide: workspaceGuide, ...state() }
  if (params.name === "create_grove_session") value = await create()
  if (params.name === "show_chapter") value = show(args.chapter)
  return reply({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError: !!value.error })
}

export const validChapter = value => value === "cover" || chapters.includes(value)
