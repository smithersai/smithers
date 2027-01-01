/**
 * The single source of truth for the Layer 2 wire contract: every definition, the 20 methods with their grants, the
 * 22 event types and the 10 `smithers-ci://current/*` resources. MCP, the TypeScript client, HTTP, SSE and outbound
 * webhooks all project these same JSON Schemas (draft 2020-12).
 *
 * Tagged unions make every known schema-valid lie unrepresentable: a cold proof with reused results, an unrun
 * decision without an approved group, a held group on `commit.unrun`, an unfinished `verification.finished`, a
 * soundness break labelled non-catastrophic, a silence rule naming a catastrophic kind, and an `operation` lookup by
 * neither or both of id and key. Every tool's root schema is a literal `type: "object"`, so each one passes the MCP
 * SDK's `ToolSchema`.
 *
 * @since 1.0.0
 */

import { Build, D, type JsonSchema, type Scope } from "./Definitions.ts"

export {
  Build,
  D,
  ERROR_CODES,
  EVENT_TYPES,
  type JsonSchema,
  type ObjectSchema,
  type Scope,
  SCOPES
} from "./Definitions.ts"

const {
  array,
  bool,
  cacheSource,
  cursor,
  empty,
  id,
  int,
  maybe,
  n,
  obj,
  oid,
  one,
  page,
  paged,
  pos,
  ref,
  str,
  txt,
  union,
  write
} = Build

const op = ref("Operation")
const methodTable = {
  status: [empty, ref("Status"), "read", "Read the three positions, cache health, and blockers"],
  inspect: [
    obj({ oid, "epoch?": n, "after?": cursor, "limit?": int(1, 100) }),
    ref("Revision"),
    "read",
    "Inspect checks, original decision, and attempts on an exact revision"
  ],
  queue: [page, paged(ref("Item")), "read", "List the ordered queue, multi-commit PRs, and unrun decisions"],
  repairs: [page, paged(ref("Repair")), "read", "List recent repairs"],
  repair: [
    obj({ id, "probesAfter?": cursor, "movesAfter?": cursor, "limit?": int(1, 100) }),
    ref("Repair"),
    "read",
    "Read probes and the rebase map"
  ],
  cacheSignals: [
    obj({
      "source?": cacheSource,
      "severity?": one("catastrophic", "non_catastrophic"),
      "after?": cursor,
      "limit?": int(1, 100)
    }),
    paged(ref("CacheSignal")),
    "read",
    "List classifier and Bazel cache signals and agent optimizations"
  ],
  cacheSilences: [
    obj({ "activeOnly?": bool, "after?": cursor, "limit?": int(1, 100) }),
    paged(ref("CacheSilence")),
    "read",
    "List model-driven benign cache silence rules"
  ],
  settings: [empty, ref("Settings"), "read", "Read saved preferences without private hints"],
  operation: [
    { ...obj({ "id?": id, "key?": id }), minProperties: 1, maxProperties: 1 },
    op,
    "read",
    "Poll one durable request by operation ID or idempotency key"
  ],
  events: [
    obj({ "after?": n, "limit?": int(1, 100) }),
    obj({ items: array(ref("Event")), next: n, more: bool }),
    "read",
    "Read ordered events after a sequence"
  ],
  attach: [
    obj({ ...write, "history?": union(one("all"), int(1, 10000)) }),
    op,
    "attach",
    "Attach the current repository"
  ],
  sync: [obj(write), op, "run", "Refresh the managed line"],
  verify: [
    obj({ ...write, oid, "cold?": bool, "speculative?": bool }),
    op,
    "run",
    "Request a complete deterministic verification, or a speculative check that never moves a head"
  ],
  enqueue: [obj({ ...write, pr: pos, source: oid }), op, "queue", "Queue this exact PR revision"],
  withdraw: [obj({ ...write, pr: pos, source: oid }), op, "queue", "Withdraw a PR and reconcile descendants"],
  retryRepair: [obj({ ...write, id }), op, "repair", "Retry a blocked reconciliation"],
  configure: [obj({ ...write, patch: ref("Patch") }), op, "manage", "Change preferences for future decisions"],
  hint: [obj({ ...write, text: maybe(str(2000)) }), op, "manage", "Replace or clear private guidance"],
  unsilenceCache: [
    obj({ ...write, silenceId: id, reason: txt }),
    op,
    "manage",
    "Re-enable investigation for a model-silenced benign cache pattern"
  ],
  detach: [obj(write), op, "manage", "Stop following this line and keep its records"]
} as const satisfies Record<string, readonly [JsonSchema, JsonSchema, Scope, string]>

/**
 * One of the 20 methods.
 *
 * @category methods
 * @since 1.0.0
 */
export type Method = keyof typeof methodTable

/**
 * A method's input schema, output schema, required grant and description.
 *
 * @category methods
 * @since 1.0.0
 */
export interface MethodSpec {
  readonly input: JsonSchema
  readonly output: JsonSchema
  readonly scope: Scope
  readonly description: string
}

/**
 * The 20 methods in contract order.
 *
 * @category methods
 * @since 1.0.0
 */
export const METHODS = Object.keys(methodTable) as ReadonlyArray<Method>

/**
 * The specification of one method.
 *
 * @category methods
 * @since 1.0.0
 * @throws {never}
 */
export const method = (name: Method): MethodSpec => {
  const [input, output, grant, description] = methodTable[name]
  return { input, output, scope: grant, description }
}

/**
 * Whether `name` is one of the 20 methods.
 *
 * @category methods
 * @since 1.0.0
 * @throws {never}
 */
export const isMethod = (name: string): name is Method => Object.hasOwn(methodTable, name)

/**
 * The methods that change a line; each takes an idempotency `key` and the expected `rev`.
 *
 * @category methods
 * @since 1.0.0
 */
export const WRITE_METHODS: ReadonlyArray<Method> = METHODS.filter((name) => methodTable[name][2] !== "read")

const nameOf = (value: JsonSchema): string | undefined =>
  typeof value["$ref"] === "string" ? value["$ref"].split("/").at(-1) : undefined

const unwrapRoot = (value: JsonSchema): JsonSchema => {
  const name = nameOf(value)
  const target = name === undefined ? undefined : D[name]
  return target !== undefined && target["type"] === "object" ? target : value
}

const rooted = (value: JsonSchema): JsonSchema => {
  const root = unwrapRoot(value)
  const found: Record<string, JsonSchema> = {}
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object") return
    const name = nameOf(node as JsonSchema)
    if (name === undefined) {
      Object.values(node).forEach(visit)
      return
    }
    if (name in found) return
    found[name] = D[name]!
    visit(found[name])
  }
  visit(root)
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...root,
    ...(Object.keys(found).length > 0 ? { $defs: found } : {})
  }
}

/**
 * The standalone input schema of a method.
 *
 * @category schemas
 * @since 1.0.0
 * @throws {never}
 */
export const input = (name: Method): JsonSchema => rooted(methodTable[name][0])

/**
 * The standalone output schema of a method.
 *
 * @category schemas
 * @since 1.0.0
 * @throws {never}
 */
export const output = (name: Method): JsonSchema => rooted(methodTable[name][1])

/**
 * The standalone schema of a named definition, such as `Error` or `Event`.
 *
 * @category schemas
 * @since 1.0.0
 * @throws {never}
 */
export const body = (name: string): JsonSchema => rooted(ref(name))

/**
 * One MCP tool definition.
 *
 * @category mcp
 * @since 1.0.0
 */
export interface Tool {
  readonly name: string
  readonly description: string
  readonly inputSchema: JsonSchema
  readonly outputSchema: JsonSchema
  readonly annotations: {
    readonly readOnlyHint: boolean
    readonly destructiveHint: boolean
    readonly idempotentHint: boolean
    readonly openWorldHint: boolean
  }
}

/**
 * The MCP tool name of a method.
 *
 * @category mcp
 * @since 1.0.0
 * @throws {never}
 */
export const toolName = (name: Method): string => `ci_${name}`

/**
 * The `ci_*` tools a session holding `grants` may list and call.
 *
 * @category mcp
 * @since 1.0.0
 * @throws {never}
 */
export const tools = (grants: ReadonlyArray<Scope>): ReadonlyArray<Tool> =>
  METHODS.filter((name) => grants.includes(methodTable[name][2])).map((name) => ({
    name: toolName(name),
    description: methodTable[name][3],
    inputSchema: input(name),
    outputSchema: output(name),
    annotations: {
      readOnlyHint: methodTable[name][2] === "read",
      destructiveHint: name === "withdraw" || name === "detach",
      idempotentHint: true,
      openWorldHint: methodTable[name][2] !== "read"
    }
  }))

/**
 * The resource URI prefix.
 *
 * @category resources
 * @since 1.0.0
 */
export const RESOURCE_PREFIX = "smithers-ci://current/"

/**
 * The six fixed resources and the read method each one projects.
 *
 * @category resources
 * @since 1.0.0
 */
export const FIXED_RESOURCES: ReadonlyArray<{ readonly name: string; readonly method: Method }> = [
  { name: "status", method: "status" },
  { name: "settings", method: "settings" },
  { name: "queue", method: "queue" },
  { name: "repairs", method: "repairs" },
  { name: "cache-signals", method: "cacheSignals" },
  { name: "cache-silences", method: "cacheSilences" }
]

/**
 * The four resource templates, the method each one reads and the input field its one parameter fills.
 *
 * @category resources
 * @since 1.0.0
 */
export const RESOURCE_TEMPLATES: ReadonlyArray<
  { readonly name: string; readonly method: Method; readonly field: string; readonly numeric: boolean }
> = [
  { name: "revisions/{oid}", method: "inspect", field: "oid", numeric: false },
  { name: "repairs/{id}", method: "repair", field: "id", numeric: false },
  { name: "operations/{id}", method: "operation", field: "id", numeric: false },
  { name: "events/{after}", method: "events", field: "after", numeric: true }
]
