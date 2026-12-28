/**
 * `smthrs pack`: list, inspect, try, keep, share and remove workflow packs.
 *
 * @since 1.0.0
 */

import { Cli, z } from "incur"
import * as Bridge from "../cli/ControlBridge.ts"
import * as Presentation from "../cli/Presentation.ts"
import * as Delegate from "../Delegate.ts"
import { terminalSafe, terminalSafeLines } from "../internal/Failure.ts"
import type * as PackManager from "../PackManager.ts"
import * as Project from "../Project.ts"

const options = Bridge.connectionOptions
const spec = z.object({ pack: z.string().min(1).describe("Pack name from pack list, or the path of a pack file") })
const readOnly = { annotations: { readOnlyHint: true } }

/**
 * Joins lines that quote a pack. A pack is someone else's text, so no value in
 * it may start a line of its own or move the cursor over another one.
 */
const page = (lines: ReadonlyArray<string>): string => lines.map(terminalSafe).join("\n")

const authority = (flow: PackManager.Flow): string =>
  [
    `capabilities: ${flow.capabilities.length === 0 ? "none" : flow.capabilities.join(", ")}`,
    ...(flow.flows.length === 0 ? [] : [`may call: ${flow.flows.join(", ")}`])
  ].join("; ")

/**
 * The review a person reads before keeping a pack.
 * @category formatting
 * @since 1.0.0
 */
export const renderInspection = (pack: PackManager.Inspection): string =>
  page([
    `${pack.name} ${pack.version} (${pack.source.kind}: ${pack.source.label})`,
    `Digest  ${pack.digest}`,
    `Needs   Smithers ${pack.requires ?? "any version"}; this is ${pack.runtime}${
      pack.compatible ? "" : " (not compatible)"
    }`,
    "Flows",
    ...pack.flows.flatMap((flow) => [`  ${flow.name}: ${flow.description}`, `    ${authority(flow)}`]),
    "Files",
    ...pack.files.map((file) => `  ${file.path} (${file.bytes} bytes)`),
    ...pack.warnings.map((warning) => `Warning: ${warning}`),
    ...pack.problems.map((problem) => `Cannot be kept: ${problem}`),
    "The digest shows whether the bytes changed, not who wrote them."
  ])

const renderList = (packs: ReadonlyArray<PackManager.Listed>): string =>
  page(
    packs.map((pack) =>
      `${pack.name} ${pack.version ?? ""} [${pack.state}] ${pack.problem ?? pack.flows.join(", ")}`.replace("  ", " ")
    )
  )

/**
 * Create the pack command group. Handlers load the pack modules on first use,
 * so no other command pays for them.
 * @category constructors
 * @since 1.0.0
 */
export const createPackCli = (runtime: Bridge.Runtime = {}) => {
  const environment = () => runtime.environment ?? process.env
  const load = () => import("../PackManager.ts")
  /** Packs belong to the local project, so `--remote` is refused before anything is read. */
  const locate = (connection: Bridge.ConnectionOptions) => ({
    root: Project.localRoot(connection, environment()),
    cwd: process.cwd()
  })
  return Cli.create("pack", { description: "Try, keep and share Markdown workflow packs in this project" })
    .command("list", {
      description: "List built-in packs and the packs this project keeps",
      mcp: readOnly,
      options,
      run: (c) =>
        Presentation.guard(c, async () => {
          const { root } = locate(c.options)
          return Bridge.project((await load()).list(root), c.options, runtime)
        }, {
          render: ({ packs }) => ({ human: renderList(packs) }),
          next: [{ command: "pack inspect explain-failure", description: "See what a pack holds and asks for" }]
        })
    })
    .command("inspect", {
      description: "Show a pack's flows, requested capabilities, files, compatibility and digest",
      mcp: readOnly,
      args: spec,
      options,
      run: (c) =>
        Presentation.guard(c, async () => {
          const location = locate(c.options)
          return Bridge.project((await load()).inspect(c.args.pack, location), c.options, runtime)
        }, {
          render: (pack) => ({ human: renderInspection(pack) }),
          next: [{
            command: `pack try ${Presentation.quote(c.args.pack)}`,
            description: "Render its prompt without keeping it or calling a model"
          }]
        })
    })
    .command("try", {
      description: "Render a pack's prompt with its example or your input; keeps nothing and calls no model",
      mcp: readOnly,
      args: spec,
      options: options.extend({
        flow: z.string().min(1).optional().describe("Flow to render when the pack holds several"),
        data: z.string().optional().describe("JSON input such as {\"args\":\"text\"}; defaults to the pack's example")
      }),
      run: (c) =>
        Presentation.guard(c, async () => {
          const location = locate(c.options)
          const { trial } = await load()
          return Bridge.project(
            trial(c.args.pack, { ...location, flow: c.options.flow, data: c.options.data }),
            c.options,
            runtime
          )
        }, {
          render: (rendered) => ({
            human: `${terminalSafeLines(rendered.prompt)}\n\n` +
              "This is the prompt a run would send. No model was called and nothing was kept."
          }),
          // `pack keep` takes a file or a built-in, so a kept pack's name has nothing to follow up.
          next: (rendered) =>
            rendered["kept"] === true ? [] : [{
              command: `pack keep ${Presentation.quote(c.args.pack)}`,
              description: "Review the pack and keep it in this project"
            }]
        })
    })
    .command("keep", {
      description: "Review a pack and keep it in this project, pinned to its digest",
      mcp: false,
      args: spec,
      options: options.extend({
        digest: z.string().regex(/^[a-f0-9]{64}$/).optional().describe(
          "Keep without a prompt, only if the pack still has this reviewed digest"
        )
      }),
      run: (c) =>
        Presentation.guard(c, async () => {
          // Accepting someone else's flow is a person's decision, like an approval.
          if (Delegate.principalOf(environment()) === "agent") throw Delegate.personOnly("pack keep")
          const location = locate(c.options)
          const [{ keep }, { Effect }] = await Promise.all([load(), import("effect")])
          return Bridge.local(
            keep(c.args.pack, {
              ...location,
              digest: c.options.digest,
              preview: (pack) =>
                Effect.sync(() => {
                  const stderr = Presentation.current()?.stderr ?? process.stderr
                  stderr.write(`${renderInspection(pack)}\n`)
                })
            }),
            c.options,
            runtime
          )
        }, {
          render: (kept) => ({
            human: kept.changed
              ? `Kept ${kept.name} ${kept.version} in ${kept.directory}`
              : `${kept.name} ${kept.version} is already kept`
          }),
          next: (kept) => {
            const flow = Array.isArray(kept["flows"]) ? String(kept["flows"][0]) : "--help"
            return [
              { command: `flow show ${Presentation.quote(flow)}`, description: "See the flow this project now has" },
              { command: `pack remove ${Presentation.quote(String(kept["name"]))}`, description: "Undo" }
            ]
          }
        })
    })
    .command("share", {
      description: "Write project flows and their fixtures to one new local pack file; sends nothing",
      mcp: false,
      args: z.object({ flow: z.string().min(1).describe("Markdown flow under .smithers/flows") }),
      options: options.extend({
        output: z.string().min(1).describe("New file to write, such as triage.pack.json"),
        name: z.string().optional().describe("Pack name; defaults to the flow name"),
        packVersion: z.string().default("1.0.0").describe("Version recorded in the pack"),
        with: z.array(z.string()).default([]).describe("Another flow to include; repeatable")
      }),
      run: (c) =>
        Presentation.guard(c, async () => {
          const location = locate(c.options)
          const { share } = await load()
          return Bridge.project(
            share([c.args.flow, ...c.options.with], {
              ...location,
              output: c.options.output,
              name: c.options.name,
              version: c.options.packVersion
            }),
            c.options,
            runtime
          )
        }, {
          render: (shared) => ({
            human: page([
              `Wrote ${shared.file}`,
              `Digest ${shared.digest}`,
              ...shared.files.map((file) => `  ${file}`),
              ...shared.omitted.map((file) => `Left out ${file}: a pack holds flow.mdx and fixtures/*.json only`),
              "Nothing was sent. Give the file to a teammate, and the digest by another route."
            ])
          }),
          next: (shared) => [{
            command: `pack try ${Presentation.quote(String(shared["file"]))}`,
            description: "What a teammate runs first, with their copy of the file"
          }]
        })
    })
    .command("remove", {
      description: "Remove a kept pack; refuses one that was edited",
      mcp: false,
      args: z.object({ name: z.string().min(1).describe("Kept pack name") }),
      options,
      run: (c) =>
        Presentation.guard(c, async () => {
          const { root } = locate(c.options)
          return Bridge.project((await load()).remove(root, c.args.name), c.options, runtime)
        }, {
          render: ({ name }) => ({ human: `Removed ${name}` }),
          next: [{ command: "flow list", description: "Check the flows this project has left" }]
        })
    })
}
