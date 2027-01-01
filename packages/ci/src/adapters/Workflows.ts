/**
 * The checks a tree's CI declares, read without running anything: every
 * GitHub workflow job step and every `package.json` `test` script, each with
 * what decides whether it may run here.
 *
 * A workflow applies only when it runs on `push` or `pull_request`; a
 * tag-only, release, schedule or dispatch workflow is proven inapplicable
 * with a witness of its triggers. An `if:` resolves to `yes` or `no` only
 * when it means the same for both events; otherwise it is `unknown`. Work a
 * local run cannot reproduce faithfully or safely is kept and blocked, never
 * dropped: a secret, write permissions, a deployment environment, a service
 * or container, a reusable workflow, an action with no local equivalent, a
 * publish or deploy step, an expression left for the runner, an untyped
 * matrix, a setup action that asks for a toolchain version the host's own
 * tools cannot be shown to be, a `needs:` on a job that is missing or
 * blocked, and a workflow or manifest that does not parse.
 *
 * @since 1.0.0
 */

import * as Yaml from "yaml"
import type { Obligation } from "../chain/index.ts"
import { canonicalDigest, compareText, sortedUnique } from "../chain/index.ts"
import * as Expression from "../inventory/Expression.ts"

type Condition = Obligation["condition"]

/**
 * One check of the inventory, where it comes from and whether it may run.
 *
 * @category models
 * @since 1.0.0
 */
export interface Check {
  readonly id: string
  readonly cwd: string
  readonly run: string
  readonly source: string
  readonly job: string
  readonly step: string
  readonly machine: string
  readonly event: string
  /** The typed digest of the matrix cell the check runs in. */
  readonly matrix: string
  readonly condition: Condition
  readonly conditionProof: string | null
  readonly blocker: string | null
  /**
   * The toolchains the job's setup actions establish before this check runs, with each requested
   * input (`actions/setup-node:node-version=22`); a bare action name asks for the runner's default.
   */
  readonly toolchains: ReadonlyArray<string>
  /** The jobs of the same workflow this check's job `needs:`, sorted. */
  readonly needs: ReadonlyArray<string>
}

/**
 * The most cells one job's matrix expands to before it is blocked.
 *
 * @category constants
 * @since 1.0.0
 */
export const MAX_MATRIX_CELLS = 64

/** Actions that only prepare the runner and change no tool: a local run already has the checkout. */
const PREPARE_ACTION = /^(?:actions\/(?:checkout|cache|cache\/restore|upload-artifact)|swatinem\/rust-cache)$/

/**
 * Actions that establish a toolchain. One that names a version, a version file, an architecture or
 * components asks for a runtime the host's own tools cannot be shown to be, so its job is blocked; one
 * that names none asks for the runner's default tool, which the host's stands for.
 */
const TOOLCHAIN_ACTION = new RegExp(
  `^(?:${
    [
      "actions/setup-(?:node|go|python|java|dotnet)",
      "pnpm/action-setup",
      "oven-sh/setup-bun",
      "denoland/setup-deno",
      "dtolnay/rust-toolchain",
      "actions-rs/toolchain",
      "(?:mlugg|goto-bus-stop)/setup-zig",
      "ruby/setup-ruby",
      "astral-sh/setup-uv"
    ].join("|")
  })$`
)

/** The `with:` inputs of a toolchain action that request a particular runtime. */
const TOOLCHAIN_INPUT =
  /^(?:[a-z]+-version(?:-file)?|distribution|global-json-file|toolchain|targets?|components|version|architecture)$/

/** The `actions/checkout` inputs that fetch something other than the commit under test. */
const CHECKOUT_INPUT = /^(?:repository|ref|path|submodules|lfs|sparse-checkout)$/

/** The refs of `dtolnay/rust-toolchain` that name the action's release rather than a toolchain. */
const ACTION_REF = /^(?:master|main|v\d+(?:\.\d+)*|[0-9a-f]{40})$/

const PUBLISH = new RegExp(
  [
    String.raw`\b(?:npm|pnpm|yarn|bun)\s+(?:npm\s+)?publish\b`,
    String.raw`\b(?:cargo|lerna|changeset)\s+publish\b`,
    String.raw`\btwine\s+upload\b`,
    String.raw`\bgem\s+push\b`,
    String.raw`\bdocker\s+push\b`,
    String.raw`--push\b`,
    String.raw`\bterraform\s+(?:apply|destroy)\b`,
    String.raw`\bkubectl\s+(?:apply|create|delete|rollout)\b`,
    String.raw`\bhelm\s+(?:install|upgrade)\b`,
    String.raw`\bgh\s+release\b`,
    String.raw`\bgit\s+push\b`,
    String.raw`\b(?:vercel|netlify|firebase|flyctl|fly)\s+deploy\b`,
    String.raw`\bwrangler\s+(?:deploy|publish)\b`,
    String.raw`\baws\s+(?:s3|cloudformation|lambda|ecs|ecr)\b`,
    String.raw`\bsemantic-release\b`,
    String.raw`\bgoreleaser\b`,
    String.raw`\bdeploy\b`
  ].join("|")
)

const SECRET = /\bsecrets\s*(?:\.\s*([A-Za-z_][A-Za-z0-9_]*)|\[\s*'([^']+)'\s*\])/

const SHELLS = new Set(["bash", "sh"])

const NO_TEST = /no test specified/

const baseOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1)
const dirOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".")
const directoryOf = (path: string): string => path.replace(/^\.\//, "").replace(/\/$/, "") || "."

/**
 * Whether a path is a GitHub workflow file.
 *
 * @category inventory
 * @since 1.0.0
 * @throws {never}
 */
export const isWorkflow = (path: string): boolean => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

const record = (value: unknown): Readonly<Record<string, unknown>> => isRecord(value) ? value : {}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim().length > 0 ? value : null)

type Cell = Readonly<Record<string, string | number | boolean>>

/** Every push or pull request this workflow runs on, with the events it names; `null` when `on` is malformed. */
const triggersOf = (
  on: unknown
): { readonly applicable: ReadonlyArray<string>; readonly named: ReadonlyArray<string> } | null => {
  const named = typeof on === "string"
    ? [on]
    : Array.isArray(on)
    ? on.filter((event): event is string => typeof event === "string")
    : isRecord(on)
    ? Object.keys(on)
    : null
  if (named === null || named.length === 0) return null
  const tagOnly = (event: string): boolean => {
    const filters = isRecord(on) ? record(on[event]) : {}
    const tags = "tags" in filters || "tags-ignore" in filters
    return tags && !("branches" in filters) && !("branches-ignore" in filters)
  }
  const applicable = ["push", "pull_request"].filter((event) => named.includes(event) && !tagOnly(event))
  return { applicable, named: [...named].sort(compareText) }
}

const writes = (permissions: unknown): boolean =>
  permissions === "write-all" ||
  (isRecord(permissions) && Object.values(permissions).some((level) => level === "write"))

const secretIn = (value: unknown): string | null => {
  if (value === undefined) return null
  const json = JSON.stringify(value)
  if (/"secrets"\s*:\s*"inherit"/.test(json)) return "secret:inherit"
  const found = SECRET.exec(json)
  return found === null ? null : `secret:${found[1] ?? found[2]}`
}

/** The typed cells of a matrix, or `null` when it is not a plain product of literal values. */
const cellsOf = (strategy: unknown): ReadonlyArray<Cell> | null => {
  const matrix = record(strategy)["matrix"]
  if (matrix === undefined) return [{}]
  if (!isRecord(matrix)) return null
  let cells: Array<Cell> = [{}]
  for (const [axis, values] of Object.entries(matrix).sort(([a], [b]) => compareText(a, b))) {
    if (axis === "include" || axis === "exclude" || !Array.isArray(values) || values.length === 0) return null
    const literal = values.every((value) =>
      typeof value === "number" || typeof value === "boolean" || (typeof value === "string" && !value.includes("${{"))
    )
    if (!literal) return null
    cells = cells.flatMap((cell) =>
      (values as ReadonlyArray<string | number | boolean>).map((value) => ({ ...cell, [axis]: value }))
    )
    if (cells.length > MAX_MATRIX_CELLS) return null
  }
  return cells
}

const scopeOf = (cell: Cell, event: string): Expression.Scope => {
  const matrix = new Map(Object.entries(cell).map(([axis, value]) => [axis.toLowerCase(), value]))
  return {
    context: (name) =>
      name === "matrix"
        ? Expression.fields((axis) => matrix.has(axis) ? Expression.value(matrix.get(axis)!) : undefined)
        : name === "github"
        ? Expression.fields((field) =>
          field === "event_name" ? Expression.value(event) : Expression.unknown(`github.${field}`)
        )
        : name === "secrets"
        ? Expression.fields((secret) => ({ kind: "secret", name: secret }), true)
        : Expression.unknown(name),
    status: { success: true, always: true, cancelled: false, failure: false }
  }
}

/** A text with every expression filled, or the blocker that keeps it from being known before the run. */
const filled = (written: string, scope: Expression.Scope): { readonly text: string } | { readonly blocker: string } => {
  const result = Expression.fill(written, scope)
  if (result.kind === "secret") return { blocker: `secret:${result.name}` }
  if (result.kind === "problem" || result.parts.some((part) => typeof part !== "string")) {
    return { blocker: "expression" }
  }
  return { text: result.parts.join("") }
}

/** What an `if:` resolves to under both events a local run stands for. */
const conditionOf = (
  written: unknown,
  cell: Cell,
  events: ReadonlyArray<string>
): { readonly condition: Condition; readonly proof: string | null; readonly blocker: string | null } => {
  if (written === undefined || written === null) return { condition: "yes", proof: null, blocker: null }
  const source = typeof written === "boolean" ? String(written) : typeof written === "string" ? written : null
  const expression = source === null ? undefined : Expression.whole(source, true)
  if (expression === undefined) return { condition: "unknown", proof: null, blocker: null }
  const verdicts = events.map((event) => Expression.evaluate(expression, scopeOf(cell, event)))
  const secret = verdicts.find((verdict) => verdict.kind === "secret")
  if (secret !== undefined && secret.kind === "secret") {
    return { condition: "unknown", proof: null, blocker: `secret:${secret.name}` }
  }
  const values = verdicts.map((verdict) =>
    verdict.kind === "ok" && verdict.residual.kind === "literal" ? Expression.truthy(verdict.residual.value) : null
  )
  if (values.some((value) => value === null) || new Set(values).size !== 1) {
    return { condition: "unknown", proof: null, blocker: null }
  }
  return values[0] === true
    ? { condition: "yes", proof: null, blocker: null }
    : { condition: "no", proof: canonicalDigest(["if", expression, events, cell]), blocker: null }
}

const both = (
  a: { readonly condition: Condition; readonly proof: string | null },
  b: { readonly condition: Condition; readonly proof: string | null }
): { readonly condition: Condition; readonly proof: string | null } =>
  a.condition === "no" ? a : b.condition === "no" ? b : a.condition === "unknown" ? a : b

const osOf = (machine: string): string | null => {
  const systems = new Set(
    machine.split(",").map((label) => label.trim().toLowerCase()).flatMap((label) =>
      /^(?:ubuntu|linux)/.test(label)
        ? ["linux"]
        : /^(?:macos|macOS|osx|darwin)/i.test(label)
        ? ["darwin"]
        : /^windows|^win32$/.test(label)
        ? ["win32"]
        : []
    )
  )
  return systems.size === 1 ? [...systems][0]! : null
}

/**
 * Why a check declared for `machine` cannot stand for a run on `platform` (such as `darwin-arm64`), or `null`.
 * A `package.json` script runs on the local machine itself.
 *
 * @category inventory
 * @since 1.0.0
 * @throws {never}
 */
export const machineBlocker = (machine: string, platform: string): string | null => {
  if (machine === "local") return null
  const host = platform.slice(0, platform.includes("-") ? platform.indexOf("-") : platform.length).toLowerCase()
  return osOf(machine) === (host === "macos" ? "darwin" : host) ? null : `runs_on:${machine}`
}

/**
 * Whether a check runs: it has no blocker and its condition is not proven `no`.
 *
 * @category inventory
 * @since 1.0.0
 * @throws {never}
 */
export const isRunnable = (check: Check): boolean => check.blocker === null && check.condition !== "no"

const NO_MATRIX = canonicalDigest(["matrix", {}])

const blocked = (
  source: string,
  job: string,
  step: string,
  id: string,
  blocker: string,
  machine = "unknown"
): Check => ({
  id,
  cwd: ".",
  run: "",
  source,
  job,
  step,
  machine,
  event: "push",
  matrix: NO_MATRIX,
  condition: "yes",
  conditionProof: null,
  blocker,
  toolchains: [],
  needs: []
})

const manifestChecks = (path: string, content: string): ReadonlyArray<Check> => {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return [{ ...blocked(path, "test", "test", `${path}#test`, "malformed_manifest", "local"), cwd: dirOf(path) }]
  }
  const test = text(record(record(parsed)["scripts"])["test"])
  if (test === null || NO_TEST.test(test)) return []
  return [{
    id: `${path}#test`,
    cwd: dirOf(path),
    run: test,
    source: path,
    job: "test",
    step: "test",
    machine: "local",
    event: "push",
    matrix: NO_MATRIX,
    condition: "yes",
    conditionProof: null,
    blocker: null,
    toolchains: [],
    needs: []
  }]
}

const sortedEntries = (value: unknown): ReadonlyArray<readonly [string, unknown]> =>
  Object.entries(record(value)).sort(([a], [b]) => compareText(a, b))

/** The action a `uses:` names, lower-cased, and the ref after its `@`. */
const actionOf = (uses: string): { readonly action: string; readonly ref: string | null } => {
  const at = uses.indexOf("@")
  return { action: (at < 0 ? uses : uses.slice(0, at)).toLowerCase(), ref: at < 0 ? null : uses.slice(at + 1) }
}

const isSetup = (action: string): boolean => PREPARE_ACTION.test(action) || TOOLCHAIN_ACTION.test(action)

const chosen = (value: unknown): boolean =>
  value !== undefined && value !== null && value !== false && value !== "" &&
  value !== "false"

/**
 * What a job's setup steps ask of the runner in one matrix cell: the toolchains they establish, and the
 * blockers that keep the host's own tools from standing for them. Two cells asking for Node 22 and Node 24
 * are each blocked with their own version, never lowered to the same host `node`.
 */
const setupOf = (
  steps: ReadonlyArray<unknown>,
  cell: Cell,
  events: ReadonlyArray<string>,
  scope: Expression.Scope
): { readonly toolchains: ReadonlyArray<string>; readonly blockers: ReadonlyArray<string> } => {
  const toolchains: Array<string> = []
  const blockers: Array<string> = []
  for (const raw of steps) {
    const step = record(raw)
    const uses = text(step["uses"])
    if (uses === null) continue
    const { action, ref } = actionOf(uses)
    if (!isSetup(action) || conditionOf(step["if"], cell, events).condition === "no") continue
    const inputs = sortedEntries(step["with"])
    if (PREPARE_ACTION.test(action)) {
      if (action !== "actions/checkout") continue
      for (const [input, value] of inputs) {
        if (CHECKOUT_INPUT.test(input) && chosen(value)) blockers.push(`unsupported_setup:${action}:${input}`)
      }
      continue
    }
    const requested: Array<string> = []
    if (action === "dtolnay/rust-toolchain" && ref !== null && !ACTION_REF.test(ref)) requested.push(`toolchain=${ref}`)
    for (const [input, value] of inputs) {
      if (!TOOLCHAIN_INPUT.test(input) || value === undefined || value === null) continue
      if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        blockers.push(`unsupported_setup:${action}:${input}`)
        continue
      }
      const written = filled(String(value), scope)
      if ("blocker" in written) blockers.push(written.blocker)
      else if (written.text.trim().length > 0) requested.push(`${input}=${written.text.trim()}`)
    }
    toolchains.push(...(requested.length === 0 ? [action] : requested.map((input) => `${action}:${input}`)))
    blockers.push(...requested.map((input) => `setup_toolchain_required:${action}:${input}`))
  }
  return { toolchains, blockers }
}

/** The jobs a job `needs:`, sorted, or `null` when `needs:` is not a job name or a list of them. */
const neededJobs = (value: unknown): ReadonlyArray<string> | null =>
  value === undefined
    ? []
    : typeof value === "string"
    ? [value]
    : Array.isArray(value) && value.every((job) => typeof job === "string")
    ? sortedUnique(value)
    : null

const jobChecks = (
  path: string,
  workflow: Readonly<Record<string, unknown>>,
  events: ReadonlyArray<string>,
  job: string,
  value: unknown
): ReadonlyArray<Check> => {
  if (!isRecord(value)) return [blocked(path, job, "job", `${path}#${job}`, "malformed_job")]
  const body = value
  const needs = neededJobs(body["needs"])
  const edges = needs ?? []
  const reusable = text(body["uses"])
  if (reusable !== null) {
    return [{ ...blocked(path, job, "job", `${path}#${job}`, `reusable_workflow:${reusable}`), needs: edges }]
  }
  const { steps: _steps, ...setting } = body
  const permissions = body["permissions"] ?? workflow["permissions"]
  const shared: Array<string | null> = [
    body["environment"] === undefined ? null : "deployment_environment",
    writes(permissions) ? "write_permissions" : null,
    body["services"] === undefined && body["container"] === undefined ? null : "container",
    secretIn(setting) ?? secretIn(workflow["env"])
  ]
  const declared = Object.keys(record(workflow["jobs"]))
  shared.push(
    needs === null ? "malformed_needs" : null,
    ...edges.filter((needed) => !declared.includes(needed)).map((needed) => `needs_missing:${needed}`)
  )
  const cells = cellsOf(body["strategy"])
  if (cells === null) {
    const reasons = [...shared, "matrix"].filter((b) => b !== null).join(",")
    return [{ ...blocked(path, job, "job", `${path}#${job}`, reasons), needs: edges }]
  }
  const defaults = record(record(body["defaults"])["run"])
  const workflowDefaults = record(record(workflow["defaults"])["run"])
  const steps = Array.isArray(body["steps"]) ? body["steps"] : []
  const names = steps.map((step, index) => text(record(step)["name"]) ?? `step ${index + 1}`)
  const out: Array<Check> = []
  cells.forEach((cell, cellIndex) => {
    const scope = scopeOf(cell, events[0]!)
    const runsOn = body["runs-on"]
    const machineText = text(runsOn) ??
      (Array.isArray(runsOn) ? runsOn.filter((label) => typeof label === "string").join(",") : "")
    const machineFilled = machineText.length === 0 ? { text: "unknown" } : filled(machineText, scope)
    const machine = "text" in machineFilled ? machineFilled.text : "unknown"
    const jobCondition = conditionOf(body["if"], cell, events)
    const setup = setupOf(steps, cell, events, scope)
    const suffix = cells.length > 1 ? `#${cellIndex}` : ""
    const before = out.length
    steps.forEach((raw, index) => {
      const step = record(raw)
      const uses = text(step["uses"])
      const run = text(step["run"])
      const label = names.indexOf(names[index]!) === index && names.lastIndexOf(names[index]!) === index
        ? names[index]!
        : `${names[index]!} (${index + 1})`
      if (uses !== null && isSetup(actionOf(uses).action)) return
      if (uses === null && run === null) return
      const stepCondition = conditionOf(step["if"], cell, events)
      const condition = both(jobCondition, stepCondition)
      const shell = text(step["shell"]) ?? text(defaults["shell"]) ?? text(workflowDefaults["shell"])
      const command = run === null ? { text: "" } : filled(run, scope)
      const directory = filled(
        text(step["working-directory"]) ?? text(defaults["working-directory"]) ??
          text(workflowDefaults["working-directory"]) ?? ".",
        scope
      )
      const own = [
        uses === null ? null : `unsupported_action:${uses.replace(/@.*$/, "")}`,
        "blocker" in machineFilled ? machineFilled.blocker : null,
        jobCondition.blocker,
        stepCondition.blocker,
        secretIn({ env: step["env"], with: step["with"] }),
        "blocker" in command ? command.blocker : null,
        "blocker" in directory ? directory.blocker : null,
        "text" in command && PUBLISH.test(command.text) ? "publish_step" : null,
        shell === null || SHELLS.has(shell) ? null : `shell:${shell}`
      ]
      const blockers = [...new Set([...shared, ...setup.blockers, ...own].filter((blocker) => blocker !== null))]
      out.push({
        id: `${path}#${job}#${index}${suffix}`,
        cwd: "text" in directory ? directoryOf(directory.text) : ".",
        run: "text" in command ? command.text : run ?? "",
        source: path,
        job,
        step: label,
        machine: machine.length > 0 ? machine : "unknown",
        event: events[0]!,
        matrix: canonicalDigest(["matrix", cell]),
        condition: condition.condition,
        conditionProof: condition.proof,
        blocker: blockers.length > 0 ? blockers.join(",") : null,
        toolchains: setup.toolchains,
        needs: edges
      })
    })
    // A job that declares no step a local run can stand for is kept, blocked.
    if (out.length === before) {
      const reasons = [...new Set(["no_runnable_steps", ...shared, ...setup.blockers].filter((b) => b !== null))]
      out.push({
        ...blocked(path, job, "job", `${path}#${job}${suffix}`, reasons.join(","), machine),
        matrix: canonicalDigest(["matrix", cell]),
        toolchains: setup.toolchains,
        needs: edges
      })
    }
  })
  return out
}

const workflowChecks = (path: string, content: string): ReadonlyArray<Check> => {
  let parsed: unknown
  try {
    parsed = Yaml.parse(content)
  } catch {
    parsed = undefined
  }
  const malformed = [blocked(path, "workflow", "parse", `${path}#parse`, "malformed_workflow")]
  if (!isRecord(parsed) || !isRecord(parsed["jobs"])) return malformed
  const triggers = triggersOf(parsed["on"])
  if (triggers === null) return malformed
  const jobs = Object.entries(parsed["jobs"]).sort(([a], [b]) => compareText(a, b))
  if (triggers.applicable.length === 0) {
    // Proven inapplicable: a local run stands for a push or a pull request, and this workflow runs on neither.
    const proof = canonicalDigest(["trigger", path, triggers.named])
    return jobs.map(([job]): Check => ({
      ...blocked(path, job, "trigger", `${path}#${job}#trigger`, ""),
      event: triggers.named[0]!,
      condition: "no",
      conditionProof: proof,
      blocker: null
    }))
  }
  const workflow = parsed
  return jobs.flatMap(([job, body]) => jobChecks(path, workflow, triggers.applicable, job, body))
}

/**
 * The checks of a tree: every workflow job step and every `package.json` `test` script, in path order.
 *
 * @category inventory
 * @since 1.0.0
 * @throws {never}
 */
export const checksOf = (tree: ReadonlyMap<string, string>): ReadonlyArray<Check> =>
  [...tree.keys()].sort(compareText).flatMap((path) =>
    baseOf(path) === "package.json"
      ? manifestChecks(path, tree.get(path)!)
      : isWorkflow(path)
      ? workflowChecks(path, tree.get(path)!)
      : []
  )
