/**
 * The local composite actions (`uses: ./path/to/action`) and local reusable
 * workflows (`uses: ./.github/workflows/<file>.yml`) a tree holds, read from
 * the tree alone so a workflow's jobs can be expanded into the steps and jobs
 * they stand for. A remote action or workflow, one the tree does not hold or
 * did not read, one that does not parse, and an action that is not composite
 * is never expanded.
 *
 * @since 1.0.0
 */

import * as Yaml from "yaml"
import {
  both,
  type Cell,
  conditionOf,
  type Inputs,
  inputsFrom,
  isRecord,
  type Proven,
  record,
  scopeOf,
  secretIn,
  text
} from "./WorkflowScope.ts"

/**
 * The deepest nesting of local composite actions or reusable workflows that is expanded; deeper, the step or job stays
 * blocked, as a cycle does.
 *
 * @category constants
 * @since 1.0.0
 */
export const MAX_EXPANSION_DEPTH = 4

/**
 * A local composite action: where its manifest is, the inputs it declares and its steps.
 *
 * @category models
 * @since 1.0.0
 */
export interface Composite {
  readonly path: string
  readonly inputs: unknown
  readonly steps: ReadonlyArray<unknown>
}

/**
 * A local reusable workflow: its path and its parsed body.
 *
 * @category models
 * @since 1.0.0
 */
export interface Callee {
  readonly path: string
  readonly workflow: Readonly<Record<string, unknown>>
  /** The inputs `on.workflow_call` declares. */
  readonly inputs: unknown
}

/**
 * Whether a path is a local action manifest an inspection reads.
 *
 * @category inventory
 * @since 1.0.0
 * @throws {never}
 */
export const isActionManifest = (path: string): boolean => /(?:^|\/)action\.ya?ml$/.test(path)

/** The repository path a local `uses:` names, or `null` when it is not local or leaves the repository. */
const localPath = (uses: string): string | null => {
  if (!uses.startsWith("./") || uses.includes("@")) return null
  const path = uses.slice(2).replace(/\/+$/, "")
  return path.split("/").some((part) => part === ".." || part === ".") ? null : path
}

const parsed = (tree: ReadonlyMap<string, string>, path: string): unknown => {
  const content = tree.get(path)
  if (content === undefined || content.startsWith("blob:")) return undefined
  try {
    return Yaml.parse(content)
  } catch {
    return undefined
  }
}

/**
 * The local composite action a `uses:` names, or `null`.
 *
 * @category expansion
 * @since 1.0.0
 * @throws {never}
 */
export const compositeAt = (uses: string, tree: ReadonlyMap<string, string>): Composite | null => {
  const directory = localPath(uses)
  if (directory === null) return null
  for (const name of ["action.yml", "action.yaml"]) {
    const path = directory.length === 0 ? name : `${directory}/${name}`
    const action = parsed(tree, path)
    if (action === undefined) continue
    const runs = record(record(action)["runs"])
    const steps = runs["using"] === "composite" ? runs["steps"] : undefined
    return Array.isArray(steps) ? { path, inputs: record(action)["inputs"], steps } : null
  }
  return null
}

const callable = (on: unknown): boolean =>
  on === "workflow_call" || (Array.isArray(on) && on.includes("workflow_call")) ||
  (isRecord(on) && "workflow_call" in on)

/**
 * The local reusable workflow a job's `uses:` names, or `null` when it is remote, missing, unparsed or not callable.
 *
 * @category expansion
 * @since 1.0.0
 * @throws {never}
 */
export const calleeAt = (uses: string, tree: ReadonlyMap<string, string>): Callee | null => {
  const path = localPath(uses)
  if (path === null || !/^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)) return null
  const workflow = parsed(tree, path)
  if (!isRecord(workflow) || !isRecord(workflow["jobs"]) || !callable(workflow["on"])) return null
  return { path, workflow, inputs: record(record(workflow["on"])["workflow_call"])["inputs"] }
}

/**
 * One step of a job as it runs: a step of the job itself, or of a local composite action one of them uses.
 *
 * @category models
 * @since 1.0.0
 */
export interface Expanded {
  readonly step: Readonly<Record<string, unknown>>
  /** Its place: the step's index in the job, then in each composite action it came from (`2.0`). */
  readonly key: string
  readonly label: string
  readonly inputs: Inputs | undefined
  /** Whether it is a step of a composite action, which reads no `defaults:` of the job or workflow. */
  readonly composite: boolean
  /** What the `if:`s of the composite action steps it came from resolve to. */
  readonly condition: Proven
  /** The blockers of the composite action steps it came from: the secrets they pass and the `if:`s they read. */
  readonly blockers: ReadonlyArray<string>
}

interface Parent extends Omit<Expanded, "step"> {
  readonly depth: number
  readonly seen: ReadonlySet<string>
}

/** Each step's label: its name, or `step <n>`, with its position when another step has the same one. */
const labelsOf = (steps: ReadonlyArray<unknown>): ReadonlyArray<string> => {
  const names = steps.map((step, index) => text(record(step)["name"]) ?? `step ${index + 1}`)
  return names.map((name, index) =>
    names.indexOf(name) === index && names.lastIndexOf(name) === index ? name : `${name} (${index + 1})`
  )
}

const expand = (
  steps: ReadonlyArray<unknown>,
  tree: ReadonlyMap<string, string>,
  cell: Cell,
  events: ReadonlyArray<string>,
  parent: Parent
): ReadonlyArray<Expanded> => {
  const labels = labelsOf(steps)
  return steps.flatMap((raw, index): ReadonlyArray<Expanded> => {
    const step = record(raw)
    const key = parent.key === "" ? String(index) : `${parent.key}.${index}`
    const label = parent.label === "" ? labels[index]! : `${parent.label} / ${labels[index]!}`
    const uses = text(step["uses"])
    const action = uses === null ? null : compositeAt(uses.trim(), tree)
    if (action === null || parent.depth >= MAX_EXPANSION_DEPTH || parent.seen.has(action.path)) {
      const { depth: _depth, seen: _seen, ...kept } = parent
      return [{ ...kept, step, key, label }]
    }
    const own = conditionOf(step["if"], cell, events, parent.inputs)
    const blockers = [...parent.blockers, own.blocker, secretIn({ env: step["env"], with: step["with"] })]
    return expand(action.steps, tree, cell, events, {
      key,
      label,
      inputs: inputsFrom(action.inputs, step["with"], scopeOf(cell, events[0]!, parent.inputs)),
      composite: true,
      condition: both(parent.condition, own),
      blockers: [...new Set(blockers.filter((blocker) => blocker !== null))],
      depth: parent.depth + 1,
      seen: new Set([...parent.seen, action.path])
    })
  })
}

/**
 * A job's steps with each local composite action they use expanded in place into its own steps, with the inputs the
 * step gives it, to {@link MAX_EXPANSION_DEPTH}. A step that uses an action that is missing, not composite, or in a
 * cycle is kept as written.
 *
 * @category expansion
 * @since 1.0.0
 * @throws {never}
 */
export const expandSteps = (
  steps: ReadonlyArray<unknown>,
  tree: ReadonlyMap<string, string>,
  cell: Cell,
  events: ReadonlyArray<string>,
  inputs: Inputs | undefined
): ReadonlyArray<Expanded> =>
  expand(steps, tree, cell, events, {
    key: "",
    label: "",
    inputs,
    composite: false,
    condition: { condition: "yes", proof: null },
    blockers: [],
    depth: 0,
    seen: new Set()
  })
