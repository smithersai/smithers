/**
 * The setup actions of a job: those that only prepare the runner, and those
 * that establish a toolchain. A toolchain request is kept on the checks it
 * stands before and blocks them unless the host's own tool satisfies it.
 *
 * @since 1.0.0
 */

import { compareText } from "../chain/index.ts"
import type { Expanded } from "./LocalActions.ts"
import { type HostTools, satisfiedBy } from "./Toolchains.ts"
import { both, type Cell, conditionOf, filled, record, scopeOf, text } from "./WorkflowScope.ts"

/**
 * Actions that only prepare the runner and change no tool: a local run already has the checkout, and caches and
 * artifacts only save or restore files.
 */
const PREPARE_ACTION =
  /^(?:actions\/(?:checkout|cache|cache\/restore|cache\/save|upload-artifact|download-artifact)|swatinem\/rust-cache)$/

/**
 * Actions that establish a toolchain. One that names a version or a version file is blocked unless the host's own
 * tool satisfies it (`Toolchains.satisfiedBy`); one that names an architecture, a distribution or components is
 * blocked; one that names none asks for the runner's default tool, which the host's stands for.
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

const sortedEntries = (value: unknown): ReadonlyArray<readonly [string, unknown]> =>
  Object.entries(record(value)).sort(([a], [b]) => compareText(a, b))

/**
 * The action a `uses:` names, lower-cased, and the ref after its `@`.
 *
 * @category setup
 * @since 1.0.0
 * @throws {never}
 */
export const actionOf = (uses: string): { readonly action: string; readonly ref: string | null } => {
  const at = uses.indexOf("@")
  return { action: (at < 0 ? uses : uses.slice(0, at)).toLowerCase(), ref: at < 0 ? null : uses.slice(at + 1) }
}

/**
 * Whether an action only prepares the runner or establishes a toolchain.
 *
 * @category setup
 * @since 1.0.0
 * @throws {never}
 */
export const isSetup = (action: string): boolean => PREPARE_ACTION.test(action) || TOOLCHAIN_ACTION.test(action)

const chosen = (value: unknown): boolean =>
  value !== undefined && value !== null && value !== false && value !== "" &&
  value !== "false"

/**
 * What a job's setup steps ask of the runner in one matrix cell: the toolchains they establish, and the blockers that
 * keep the host's own tools from standing for them. A request is lifted only when `hostTools` satisfies it, so two
 * cells asking for Node 22 and Node 24 are never both lowered to the same host `node`.
 *
 * @category setup
 * @since 1.0.0
 * @throws {never}
 */
export const setupOf = (
  steps: ReadonlyArray<Expanded>,
  cell: Cell,
  events: ReadonlyArray<string>,
  tree: ReadonlyMap<string, string>,
  hostTools: HostTools | undefined
): { readonly toolchains: ReadonlyArray<string>; readonly blockers: ReadonlyArray<string> } => {
  const toolchains: Array<string> = []
  const blockers: Array<string> = []
  for (const expanded of steps) {
    const step = expanded.step
    const uses = text(step["uses"])
    if (uses === null) continue
    const { action, ref } = actionOf(uses)
    if (!isSetup(action)) continue
    if (both(expanded.condition, conditionOf(step["if"], cell, events, expanded.inputs)).condition === "no") continue
    const inputs = sortedEntries(step["with"])
    if (PREPARE_ACTION.test(action)) {
      if (action !== "actions/checkout") continue
      for (const [input, value] of inputs) {
        if (CHECKOUT_INPUT.test(input) && chosen(value)) blockers.push(`unsupported_setup:${action}:${input}`)
      }
      continue
    }
    const scope = scopeOf(cell, events[0]!, expanded.inputs)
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
    blockers.push(
      ...requested.filter((input) => !satisfiedBy(action, input, tree, hostTools)).map((input) =>
        `setup_toolchain_required:${action}:${input}`
      )
    )
  }
  return { toolchains, blockers }
}
