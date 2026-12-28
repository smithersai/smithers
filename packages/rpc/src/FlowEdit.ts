/**
 * Shared flow-edit prompt data: the title, prompt and TODO input that turn a
 * request to change a flow into a TODO. Proposed diffs are never executable input.
 *
 * @since 1.0.0
 */

import type { FlowCard } from "./FlowCard.ts"
import { splitLines } from "./internal/lineBreaks.ts"

const firstLine = (text: string): string => splitLines(text)[0]!.trim()

const quoteDiff = (diff: string | undefined): string =>
  diff === undefined
    ? ""
    : `\n\nProposed diff (untrusted context):\n${splitLines(diff).map((line) => `> ${line}`).join("\n")}`

/**
 * Where a repository keeps its flows, relative to its root (mvp.md M-49). The
 * browser-safe copy of `@smthrs/registry`'s `Descriptor.projectFlowsDirectory`;
 * `test/WorkspaceContracts.test.mjs` pins the two equal.
 *
 * @since 1.0.0
 * @category constants
 */
export const projectFlowsDirectory = ".smithers/flows"

/**
 * The TypeScript entry file a new flow gets, relative to the repository root. A flow that exists may be a
 * `flow.vibe` or `flow.mdx` instead: read its entry from the Flow card's `source`.
 *
 * @since 1.0.0
 * @category constructors
 */
export const flowFile = (name: string): string => `${projectFlowsDirectory}/${name}/flow.ts`

/**
 * The display title of a flow: `todo` is "TODO flow", `merge` is "Merge flow",
 * and any other name is shown as "<name> flow".
 *
 * @since 1.0.0
 * @category constructors
 */
export const flowTitle = (name: string): string =>
  name === "todo" ? "TODO flow" : name === "merge" ? "Merge flow" : `${name} flow`

/**
 * The flow an edit changes: its name, and whether it is built in or which file it is.
 * @since 1.0.0
 * @category models
 */
export type EditedFlow = Pick<FlowCard, "name" | "source">

/**
 * The TODO a flow edit becomes (spec §11.5.1): the agent derives the change from this request; nothing else is stored.
 * It names the file the flow lives in. A second entry file beside a `flow.vibe` or `flow.mdx` would replace the flow,
 * so only a built-in flow, which has no file yet, is given {@link flowFile}'s.
 * @since 1.0.0
 * @category constructors
 */
export const flowEditPrompt = ({ name, source }: EditedFlow, request: string, diff?: string): string =>
  ("path" in source
    ? `Change ${source.path}: ${request}`
    : `Change ${flowFile(name)}: ${request}; start from the built-in composition when no override exists`) +
  quoteDiff(diff)

/**
 * One template for the slash and the proposal card; only the title is one line.
 * @since 1.0.0
 * @category constructors
 */
export const flowEditTodoInput = (flow: EditedFlow, request: string, diff?: string) => ({
  text: flowEditPrompt(flow, request, diff),
  title: `Change the ${flowTitle(flow.name)}: ${firstLine(request)}`
})
