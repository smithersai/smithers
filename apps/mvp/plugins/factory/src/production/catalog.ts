import { Core } from "@smthrs/app-core"

/** The same catalog serves the CLI, host-drawn review strip and MCP. */
export const collections = ["changes", "reviews", "runs", "artifacts", "revisions", "repository", "proposal"] as const
export const projections: Core.Projection[] = collections.map((name) => ({
  name: "factory/" + name,
  title: "Read factory " + name,
  collection: name
}))

const text = { type: "string", minLength: 1, maxLength: 8192 } as const

const payload = (required: string[], optional: string[] = []): Core.Flow["payload"] => ({
  type: "object",
  properties: Object.fromEntries([...required, ...optional].map((key) => [key, text])),
  required,
  additionalProperties: false
})

const fault = (code: string, message: string) => new Core.Failed(code, message)
const identifier = /^[a-z][a-z0-9-]{0,47}$/
const pathPattern = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/
const fields = (row: Core.Json | undefined): Core.Fields =>
  typeof row === "object" && row !== null && !Array.isArray(row) ? (row as Core.Fields) : {}

const collectors = ["collect direct", "collect transitive", "collect citations"]
const indexes = ["index by path", "index by target"]
const words = (value: Core.Json | undefined) =>
  value === undefined
    ? []
    : String(value)
        .split(/[\s,]+/)
        .filter(Boolean)
const tracked = (path: string) =>
  path.length <= 400 &&
  /^[a-zA-Z0-9_.@/-]+$/.test(path) &&
  path.split("/").every((part) => part && part !== "." && part !== ".." && !/^\.git$/i.test(part))

/**
 * The parts of a source rule: which files start it, how far it reaches and the
 * declaration that must agree with it. A string says what is wrong instead.
 */
function sourceRule(p: Core.Fields, spec: string): Core.Fields | string {
  const extra = ["sources", "scope", "target", "witness", "start", "end", "needs"].filter((key) => p[key] !== undefined)
  if (spec.startsWith("emit\n")) return extra.length ? "A file template takes no " + extra.join(", ") + "." : {}
  if (p.contains !== undefined) return "Only a file template takes contains."
  if (indexes.includes(spec)) {
    const wrong = extra.filter((key) => key !== "needs")
    if (wrong.length) return "An index takes no " + wrong.join(", ") + "."
    return words(p.needs).length ? {} : "List the collectors to index in needs."
  }
  if (p.needs !== undefined) return "A collector takes no needs."
  const sources = [...new Set(words(p.sources))]
  if (!sources.length || sources.length > 128 || !sources.every(tracked)) return "List 1 to 128 tracked source paths in sources."
  const scope = String(p.scope ?? "")
  if (scope && !tracked(scope.replace(/\/$/, ""))) return "Use a repository directory for scope."
  const target = String(p.target ?? "")
  if (!/^\/\/[\w./-]*:[\w.-]+$/.test(target)) return "Name the target that reads these files, such as //packages/app:test."
  const bounds = [p.witness, p.start, p.end].filter((value) => value !== undefined).length
  if (bounds && bounds < 3) return "Give witness, start and end together."
  if (bounds && !tracked(String(p.witness))) return "Use a tracked path for witness."
  return {
    sources,
    scope,
    target,
    ...(bounds ? { witness: String(p.witness), start: String(p.start), end: String(p.end) } : {})
  }
}

export function catalog(context: { base: string; now: number; edition: string }): Core.Flow[] {
  const common = { at: context.now, base: context.base }
  const actor = (tx: Core.Tx) => (tx.act === "agent" ? "Agent" : tx.subject)
  return [
    {
      tag: "factory/create",
      title: "Append a file recipe to the stack",
      description:
        "Provide an id, title, output path and spec. A file template starts with emit and a newline and references a prior change as {{id}}. " +
        "To capture which files a target reads, use collect direct, collect transitive (follows imports through helpers) or collect citations, with sources and target. " +
        "Separate several sources with commas. Add witness, start and end to compare the result with a tracked declaration. " +
        "Use index by path or index by target with needs to combine collectors.",
      payload: payload(
        ["id", "title", "spec", "output"],
        ["contains", "sources", "scope", "target", "witness", "start", "end", "needs"]
      ),
      run(p, tx) {
        const id = String(p.id)
        const spec = String(p.spec)
        const output = String(p.output)
        if (!identifier.test(id) || ["all", "constructor", "prototype"].includes(id) || tx.get("changes", id)) {
          return fault("invalid_id", "Choose a unique lowercase change ID.")
        }
        if (
          !String(p.title).trim() ||
          String(p.title).length > 160 ||
          !(collectors.includes(spec) || indexes.includes(spec) || (spec.startsWith("emit\n") && spec.slice(5).trim()))
        ) {
          return fault("invalid_recipe", "Give this change a title and a file body, or a collect or index rule.")
        }
        const rule = sourceRule(p, spec)
        if (typeof rule === "string") return fault("invalid_recipe", rule)
        const rows = tx.rows("changes")
        if (
          rows.length >= 64 ||
          !pathPattern.test(output) ||
          output.length > 200 ||
          rows.some((row) => {
            const path = String(fields(row).output).toLowerCase()
            const next = output.toLowerCase()
            return path === next || path.startsWith(next + "/") || next.startsWith(path + "/")
          })
        ) {
          return fault("output_conflict", "Use a unique relative output path within the stack limit.")
        }
        const needs = indexes.includes(spec)
          ? [...new Set(words(p.needs))]
          : [...new Set(Array.from(spec.matchAll(/\{\{([\w-]+)\}\}/g), (m) => m[1]!))]
        if (needs.some((key) => !tx.get("changes", key))) return fault("missing_input", "Reference an earlier change.")
        if (
          indexes.includes(spec) &&
          needs.some((key) => !collectors.includes(String(fields(tx.get("changes", key)).spec)))
        ) {
          return fault("missing_input", "An index combines collectors.")
        }
        const row = { ...p, ...rule, ...common, author: actor(tx), needs, rev: 1, order: rows.length }
        tx.put("changes", id, row)
        return row
      }
    },
    {
      tag: "factory/amend",
      title: "Amend the exact revision of an existing change",
      description:
        "Use the revision number as a string. Read changes for the current spec. Existing acceptance requirements stay fixed.",
      payload: payload(["id", "rev", "spec"]),
      run(p, tx) {
        const id = String(p.id)
        const row = fields(tx.get("changes", id))
        if (!row.id || String(row.rev) !== p.rev) return fault("stale", "This revision moved. Reload and compare.")
        const spec = String(p.spec)
        if (row.spec === spec) return fault("unchanged", "The specification has not changed.")
        const collects = String(row.spec).startsWith("collect ")
        if (
          !spec.trim() ||
          (collects && !collectors.includes(spec)) ||
          (!collects &&
            (String(row.spec).startsWith("emit\n")
              ? !spec.startsWith("emit\n") || !spec.slice(5).trim()
              : !indexes.includes(spec)))
        )
          return fault("invalid_recipe", "Choose a valid recipe for this output.")
        const dependencies = Array.from(spec.matchAll(/\{\{([\w-]+)\}\}/g), (m) => m[1]!)
        if (dependencies.some((key) => !(Number(fields(tx.get("changes", key)).order) < Number(row.order)))) {
          return fault("cycle", "An output may depend only on earlier changes.")
        }
        const needs = spec.startsWith("emit\n") ? [...new Set(dependencies)] : (row.needs ?? [])
        const next = {
          ...row,
          ...common,
          ...(dependencies.length || row.needs ? { needs } : {}),
          rev: Number(row.rev) + 1,
          author: actor(tx),
          spec
        }
        tx.put("changes", id, next)
        return next
      }
    },
    {
      tag: "factory/rebuild",
      title: "Rebuild the requested stack edition",
      description:
        "Use a unique request key and the edition from factory/repository. Read factory/runs with that key to check completion.",
      payload: payload(["request", "edition"]),
      run(p, tx) {
        const request = String(p.request)
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(request))
          return fault("invalid_key", "Choose a short alphanumeric request ID.")
        const prior = fields(tx.get("runs", request))
        if (prior.request)
          return prior.edition === p.edition ? prior : fault("conflict", "This key belongs to another edition.")
        if (!tx.rows("changes").length) return fault("empty", "Create a change first.")
        if (p.edition !== context.edition) return fault("stale", "The stack changed. Reopen the factory.")
        if (tx.rows("runs").some((run) => fields(run).state === "Running"))
          return fault("busy", "A build is already in progress.")
        const row = { ...common, request, edition: context.edition, state: "Running", author: actor(tx) }
        tx.put("runs", request, row)
        return row
      }
    },
    {
      tag: "factory/approve",
      title: "Accept a checked change",
      personOnly: "The reviewer must accept this exact output.",
      payload: payload(["id", "seal"]),
      run(p, tx) {
        const id = String(p.id)
        const artifact = fields(tx.get("artifacts", id))
        if (!artifact.seal || p.seal !== artifact.seal || artifact.state !== "Review") {
          return fault("stale", "Verify the current revision before accepting it.")
        }
        const row = { ...common, id, seal: artifact.seal, rev: artifact.rev!, author: tx.subject }
        tx.put("reviews", id, row)
        return row
      }
    }
  ]
}
