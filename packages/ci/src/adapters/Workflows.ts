/**
 * The checks a tree's CI declares, read without running anything: every
 * GitHub workflow job step and every `package.json` `test` script, each with
 * what decides whether it may run here; where no workflow runs on a push or
 * a pull request, the test each root build manifest implies.
 *
 * A workflow applies only when it runs on `push` or `pull_request`; a
 * tag-only, release, schedule or dispatch workflow is proven inapplicable
 * with a witness of its triggers. An `if:` resolves to `yes` or `no` only
 * when it means the same for both events; otherwise it is `unknown`. Work a
 * local run cannot reproduce faithfully or safely is kept and blocked, never
 * dropped: a secret, write permissions, a deployment environment, a service
 * or container, a reusable workflow, an action with no local equivalent, a
 * publish or deploy step, an expression left for the runner, a matrix that
 * is not literal (`Matrix`), a shell other than Bash or `sh`, a setup action
 * that asks for a toolchain version the host's own tools cannot be shown to
 * be, a `needs:` on a job that is missing or blocked, and a workflow or
 * manifest that does not parse.
 *
 * Work proven not to run on a push or a pull request blocks nothing: a job
 * or step whose `if:` is proven `no`, and a job that needs one proven not to
 * run unless its own `if:` calls a status function, is kept as proven
 * inapplicable. A local composite action and a local reusable workflow are
 * expanded into the steps and jobs they stand for, under the same rules.
 *
 * @since 1.0.0
 */

import * as Yaml from "yaml"
import { canonicalDigest, compareText, sortedUnique } from "../chain/index.ts"
import { calleeAt, expandSteps, MAX_EXPANSION_DEPTH } from "./LocalActions.ts"
import { cellsOf } from "./Matrix.ts"
import { rootManifestChecks } from "./RootManifests.ts"
import { actionOf, isSetup, setupOf } from "./SetupActions.ts"
import type { HostTools } from "./Toolchains.ts"
import {
  both,
  type Condition,
  conditionOf,
  filled,
  guardsStatus,
  type Inputs,
  inputsFrom,
  isRecord,
  type Proven,
  record,
  scopeOf,
  secretIn,
  text
} from "./WorkflowScope.ts"

export { MAX_MATRIX_CELLS } from "./Matrix.ts"
export { type HostTools } from "./Toolchains.ts"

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

/**
 * Whether a step's `shell:` is Bash or a POSIX `sh`, bare or as a GitHub template with only the options that leave a
 * script's meaning to the script: `-e`, `-u`, `-x`, `-o pipefail` (or `-eo pipefail` and the like), and Bash's
 * `--noprofile` and `--norc`, ending in `{0}`. PowerShell, `cmd`, Python and a shell named by path are not.
 *
 * @category inventory
 * @since 1.0.0
 * @throws {never}
 */
export const isPosixShell = (shell: string): boolean => {
  const [program, ...rest] = shell.trim().split(/\s+/)
  if (program !== "bash" && program !== "sh") return false
  if (rest.length === 0) return true
  if (rest.pop() !== "{0}") return false
  for (let index = 0; index < rest.length; index++) {
    const option = rest[index]!
    if (program === "bash" && (option === "--noprofile" || option === "--norc")) continue
    const flags = /^-([eux]*)(o?)$/.exec(option)
    if (flags === null || flags[0] === "-") return false
    // `-o` takes the option it sets: only `pipefail` is read.
    if (flags[2] === "o" && rest[++index] !== "pipefail") return false
  }
  return true
}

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

/** The jobs a job `needs:`, sorted, or `null` when `needs:` is not a job name or a list of them. */
const neededJobs = (value: unknown): ReadonlyArray<string> | null =>
  value === undefined
    ? []
    : typeof value === "string"
    ? [value]
    : Array.isArray(value) && value.every((job) => typeof job === "string")
    ? sortedUnique(value)
    : null

/** What every job of one workflow is read against: the tree, the host's tools and the jobs whose `if:` guards. */
interface Reading {
  readonly tree: ReadonlyMap<string, string>
  readonly hostTools: HostTools | undefined
  readonly events: ReadonlyArray<string>
  /** The jobs that may run after a needed job was skipped, because their `if:` calls a status function. */
  readonly guarded: Set<string>
}

/** Where a job is read: at the top of its workflow, or as a job of a local reusable workflow another job calls. */
interface Frame {
  /** The caller's job name and `/` before every job name, or nothing at the top. */
  readonly prefix: string
  readonly inputs: Inputs | undefined
  /** What the callers' `if:`s resolve to, and what they block with: secrets, write permissions, needs. */
  readonly condition: Proven
  readonly blockers: ReadonlyArray<string>
  readonly needs: ReadonlyArray<string>
  readonly guarded: boolean
  readonly depth: number
  readonly seen: ReadonlySet<string>
}

const TOP: Frame = {
  prefix: "",
  inputs: undefined,
  condition: { condition: "yes", proof: null },
  blockers: [],
  needs: [],
  guarded: false,
  depth: 0,
  seen: new Set()
}

const present = (
  blockers: ReadonlyArray<string | null>
): ReadonlyArray<string> => [...new Set(blockers.filter((blocker) => blocker !== null))]

/** One check that stands for a whole job, proven not to run when its condition is `no`. */
const wholeJob = (
  path: string,
  job: string,
  id: string,
  condition: Proven,
  blockers: ReadonlyArray<string>,
  rest: Partial<Check>
): Check =>
  condition.condition === "no"
    ? { ...blocked(path, job, "job", id, ""), ...rest, condition: "no", conditionProof: condition.proof, blocker: null }
    : { ...blocked(path, job, "job", id, blockers.join(",")), ...rest, condition: condition.condition }

const jobChecks = (
  reading: Reading,
  path: string,
  workflow: Readonly<Record<string, unknown>>,
  frame: Frame,
  job: string,
  value: unknown
): ReadonlyArray<Check> => {
  const name = `${frame.prefix}${job}`
  const id = `${path}#${name}`
  const { events } = reading
  if (!isRecord(value)) return [wholeJob(path, name, id, frame.condition, ["malformed_job"], { needs: frame.needs })]
  const body = value
  if (frame.guarded || guardsStatus(body["if"])) reading.guarded.add(name)
  const needs = neededJobs(body["needs"])
  const edges = sortedUnique([...frame.needs, ...(needs ?? []).map((needed) => `${frame.prefix}${needed}`)])
  const declared = Object.keys(record(workflow["jobs"]))
  const checked = [
    ...frame.blockers,
    needs === null ? "malformed_needs" : null,
    ...(needs ?? []).filter((needed) => !declared.includes(needed)).map((needed) => `needs_missing:${needed}`)
  ]
  // A job-level `if:` reads no matrix: it is decided before the matrix expands.
  const whole = conditionOf(body["if"], {}, events, frame.inputs)
  const overall = both(frame.condition, whole)
  const reusable = text(body["uses"])
  if (reusable !== null) {
    const callee = calleeAt(reusable.trim(), reading.tree)
    const blockers = present([
      ...checked,
      whole.blocker,
      writes(body["permissions"] ?? workflow["permissions"]) ? "write_permissions" : null,
      secretIn(body) ?? secretIn(workflow["env"])
    ])
    const expandable = callee !== null && body["strategy"] === undefined && frame.depth < MAX_EXPANSION_DEPTH &&
      !frame.seen.has(callee.path)
    const expanded = !expandable ? [] : Object.entries(record(callee.workflow["jobs"]))
      .sort(([a], [b]) => compareText(a, b))
      .flatMap(([calleeJob, calleeBody]) =>
        jobChecks(
          reading,
          path,
          callee.workflow,
          {
            prefix: `${name}/`,
            inputs: inputsFrom(callee.inputs, body["with"], scopeOf({}, events[0]!, frame.inputs)),
            condition: overall,
            blockers,
            needs: edges,
            guarded: frame.guarded || guardsStatus(body["if"]),
            depth: frame.depth + 1,
            seen: new Set([...frame.seen, callee.path])
          },
          calleeJob,
          calleeBody
        )
      )
    return expanded.length > 0
      ? expanded
      : [wholeJob(path, name, id, overall, present([`reusable_workflow:${reusable}`, ...blockers]), { needs: edges })]
  }
  const { steps: _steps, ...setting } = body
  const permissions = body["permissions"] ?? workflow["permissions"]
  const shared = present([
    ...checked,
    body["environment"] === undefined ? null : "deployment_environment",
    writes(permissions) ? "write_permissions" : null,
    body["services"] === undefined && body["container"] === undefined ? null : "container",
    secretIn(setting) ?? secretIn(workflow["env"])
  ])
  const cells = cellsOf(body["strategy"])
  if (cells === null) {
    return [wholeJob(path, name, id, overall, present([...shared, whole.blocker, "matrix"]), { needs: edges })]
  }
  const defaults = record(record(body["defaults"])["run"])
  const workflowDefaults = record(record(workflow["defaults"])["run"])
  const steps = Array.isArray(body["steps"]) ? body["steps"] : []
  const out: Array<Check> = []
  cells.forEach((cell, cellIndex) => {
    const scope = scopeOf(cell, events[0]!, frame.inputs)
    const runsOn = body["runs-on"]
    const machineText = text(runsOn) ??
      (Array.isArray(runsOn) ? runsOn.filter((label) => typeof label === "string").join(",") : "")
    const machineFilled = machineText.length === 0 ? { text: "unknown" } : filled(machineText, scope)
    const machine = "text" in machineFilled ? machineFilled.text : "unknown"
    const jobIf = conditionOf(body["if"], cell, events, frame.inputs)
    const jobCondition = both(frame.condition, jobIf)
    const expanded = expandSteps(steps, reading.tree, cell, events, frame.inputs)
    const setup = setupOf(expanded, cell, events, reading.tree, reading.hostTools)
    const suffix = cells.length > 1 ? `#${cellIndex}` : ""
    const before = out.length
    for (const { blockers: outer, composite, condition: via, inputs, key, label, step } of expanded) {
      const uses = text(step["uses"])
      const run = text(step["run"])
      if (uses !== null && isSetup(actionOf(uses).action)) continue
      if (uses === null && run === null) continue
      const stepCondition = conditionOf(step["if"], cell, events, inputs)
      const condition = both(jobCondition, both(via, stepCondition))
      // A composite action's steps read no `defaults:` of the job or workflow that uses it.
      const fallback = (field: string): string | null =>
        composite ? null : text(defaults[field]) ?? text(workflowDefaults[field])
      const shell = text(step["shell"]) ?? fallback("shell")
      const stepScope = scopeOf(cell, events[0]!, inputs)
      const command = run === null ? { text: "" } : filled(run, stepScope)
      const directory = filled(text(step["working-directory"]) ?? fallback("working-directory") ?? ".", stepScope)
      const own = [
        uses === null ? null : `unsupported_action:${uses.replace(/@.*$/, "")}`,
        "blocker" in machineFilled ? machineFilled.blocker : null,
        jobIf.blocker,
        ...outer,
        stepCondition.blocker,
        secretIn({ env: step["env"], with: step["with"] }),
        "blocker" in command ? command.blocker : null,
        "blocker" in directory ? directory.blocker : null,
        "text" in command && PUBLISH.test(command.text) ? "publish_step" : null,
        shell === null || isPosixShell(shell) ? null : `shell:${shell}`
      ]
      // Work proven not to run blocks nothing: its secrets, permissions and publishing never reach a push.
      const blockers = condition.condition === "no" ? [] : present([...shared, ...setup.blockers, ...own])
      out.push({
        id: `${path}#${name}#${key}${suffix}`,
        cwd: "text" in directory ? directoryOf(directory.text) : ".",
        run: "text" in command ? command.text : run ?? "",
        source: path,
        job: name,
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
    }
    // A job that declares no step a local run can stand for is kept, blocked.
    if (out.length === before) {
      const reasons = present(["no_runnable_steps", ...shared, jobIf.blocker, ...setup.blockers])
      out.push(wholeJob(path, name, `${id}${suffix}`, jobCondition, reasons, {
        machine,
        matrix: canonicalDigest(["matrix", cell]),
        toolchains: setup.toolchains,
        needs: edges
      }))
    }
  })
  return out
}

/**
 * The checks of a workflow's jobs with each `needs:` on a job expanded from a local reusable workflow standing for
 * every job it expanded to, and each job that needs one proven not to run proven not to run itself, unless its
 * `if:` calls a status function (GitHub skips it; `always()` runs it and its own `if:` decides). A reusable
 * workflow's job is skipped only when every job it expanded to is: one skipped by its own `if:` fails nothing.
 */
const settled = (checks: ReadonlyArray<Check>, guarded: ReadonlySet<string>): ReadonlyArray<Check> => {
  const names = new Set(checks.map((check) => check.job))
  const expansion = (needed: string): ReadonlyArray<string> => {
    if (names.has(needed)) return [needed]
    const called = [...names].filter((job) => job.startsWith(`${needed}/`))
    return called.length > 0 ? called : [needed]
  }
  const written = new Map(checks.map((check) => [check.job, check.needs]))
  let out = checks.map((check): Check => ({ ...check, needs: sortedUnique(check.needs.flatMap(expansion)) }))
  for (;;) {
    const jobs = new Map<string, Array<Check>>()
    for (const check of out) jobs.set(check.job, [...(jobs.get(check.job) ?? []), check])
    const skipped = (job: string): boolean => jobs.get(job)?.every((check) => check.condition === "no") === true
    const unmet = (job: string): string | undefined =>
      written.get(job)!.find((needed) => expansion(needed).every(skipped))
    const job = [...jobs.keys()].find((name) => !guarded.has(name) && !skipped(name) && unmet(name) !== undefined)
    if (job === undefined) return out
    const needed = unmet(job)!
    const proof = canonicalDigest(["needs", job, needed, jobs.get(expansion(needed)[0]!)![0]!.conditionProof])
    out = out.map((check) =>
      check.job === job ? { ...check, condition: "no", conditionProof: proof, blocker: null } : check
    )
  }
}

const workflowChecks = (
  path: string,
  content: string,
  tree: ReadonlyMap<string, string>,
  hostTools: HostTools | undefined
): ReadonlyArray<Check> => {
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
  const reading: Reading = { tree, hostTools, events: triggers.applicable, guarded: new Set() }
  const checks = jobs.flatMap(([job, body]) => jobChecks(reading, path, workflow, TOP, job, body))
  return settled(checks, reading.guarded)
}

/**
 * The checks of a tree: every workflow job step and every `package.json` `test` script, in path order, with the test
 * command each root build manifest implies where no workflow runs on a push or a pull request and no root
 * `package.json` declares a test (`RootManifests`). A setup action's version request is lifted only where `hostTools`
 * (the host's tool versions, by tool) satisfies it; without them every request blocks.
 *
 * @category inventory
 * @since 1.0.0
 * @throws {never}
 */
export const checksOf = (tree: ReadonlyMap<string, string>, hostTools?: HostTools): ReadonlyArray<Check> => {
  const declared = [...tree.keys()].sort(compareText).flatMap((path) =>
    baseOf(path) === "package.json"
      ? manifestChecks(path, tree.get(path)!)
      : isWorkflow(path)
      ? workflowChecks(path, tree.get(path)!, tree, hostTools)
      : []
  )
  const implied = rootManifestChecks(tree, declared, hostTools)
  // Each path's checks keep their order: the sort is stable.
  return implied.length === 0 ? declared : [...declared, ...implied].sort((a, b) => compareText(a.source, b.source))
}
