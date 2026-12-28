/**
 * `smthrs worktrees`: a folder for every branch or agent, without a second
 * copy of the repository.
 *
 * @since 1.0.0
 */

import { Cli, z } from "incur"
import * as Fs from "node:fs/promises"
import { homedir } from "node:os"
import { resolve } from "node:path"
import * as CliError from "../CliError.ts"
import * as Files from "../internal/WorktreeFiles.ts"
import * as Worktrees from "../internal/Worktrees.ts"
import type * as Bridge from "./ControlBridge.ts"
import * as Presentation from "./Presentation.ts"

const bytes = (count: number): string =>
  count < 1024
    ? `${count} B`
    : count < 1048576
    ? `${(count / 1024).toFixed(1)} KB`
    : `${(count / 1048576).toFixed(1)} MB`

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`

const branchOf = (entry: Worktrees.Entry): string => entry.branch ?? `detached at ${entry.base.slice(0, 12)}`

/** One created worktree, for a person.
 * @category formatting
 * @since 1.0.0
 */
export const createdText = (made: Worktrees.Created): string =>
  [
    made.path,
    `branch: ${branchOf(made)}`,
    `storage: ${made.strategy}. ${made.storage}`,
    ...made.notes
  ].join("\n")

/** The list of worktrees, for a person.
 * @category formatting
 * @since 1.0.0
 */
export const listText = (entries: ReadonlyArray<Worktrees.Entry>): string =>
  entries.length === 0
    ? "No worktrees. Create one with: smthrs worktrees create NAME"
    : entries.map((entry) =>
      `${entry.name}  ${branchOf(entry)}  ${entry.state === "ready" ? entry.strategy : entry.state}\n  ${entry.path}`
    ).join("\n")

/** What each worktree holds, for a person.
 * @category formatting
 * @since 1.0.0
 */
export const statusText = (report: Report): string =>
  [
    `storage: ${report.storage.strategy}. ${report.storage.reason}`,
    `new worktrees go to: ${report.storage.location}`,
    ...report.worktrees.flatMap((entry) => [
      `${entry.name}  ${branchOf(entry)}  ${entry.state}`,
      `  ${entry.path}`,
      ...(entry.state === "ready"
        ? [
          `  ${plural(entry.commitsAhead, "commit")} ahead, ${plural(entry.changedFiles, "changed file")}` +
          ` (${bytes(entry.changedBytes)})`
        ]
        : []),
      ...entry.unsaved.map((reason) => `  only here: ${reason}`),
      ...(entry.inUseBy.length > 0 ? [`  in use by process ${entry.inUseBy.join(", ")}`] : []),
      ...(entry.removable ? ["  nothing would be lost by removing it"] : [])
    ])
  ].join("\n")

/** What a collection did, for a person.
 * @category formatting
 * @since 1.0.0
 */
export const collectedText = (result: Worktrees.Collected): string =>
  [
    ...result.removed.map((item) => `${result.dryRun ? "would remove" : "removed"} ${item}`),
    ...result.kept.map((item) => `kept ${item}`)
  ].join("\n") || "Nothing to collect."

/** The answer of `worktrees status`.
 * @category models
 * @since 1.0.0
 */
export interface Report {
  readonly storage: { readonly location: string } & Files.Capability
  readonly worktrees: ReadonlyArray<Worktrees.Status>
}

/**
 * Builds the `worktrees` command group.
 *
 * @category constructors
 * @since 1.0.0
 */
export const createWorktreesCli = (config: Bridge.Runtime = {}, replaced: Partial<Files.Host> = {}) => {
  const environment = config.environment ?? process.env
  const host: Files.Host = { ...Files.nodeHost(environment, environment["HOME"] ?? homedir()), ...replaced }
  const root = z.string().optional().describe("Any folder of the repository; defaults to the current one")
  const opened = (options: { readonly root?: string | undefined }) =>
    Worktrees.open(host, resolve(options.root ?? process.cwd()))
  const name = z.string().describe("Worktree name, as `worktrees list` prints it")

  return Cli.create("worktrees", {
    description: "Give each branch or agent its own folder without another copy of the repository"
  })
    .command("create", {
      description: "Create a worktree on a new branch, or open an existing branch",
      mcp: { annotations: { readOnlyHint: false } },
      args: z.object({ name: z.string().describe("Branch to create or open, such as fix-login or feat/login") }),
      options: z.object({
        root,
        from: z.string().optional().describe("Commit, tag or branch to start from; defaults to HEAD"),
        detach: z.boolean().default(false).describe("Check out a commit without a branch"),
        dir: z.string().optional().describe("Folder that holds the worktrees; defaults to REPOSITORY.worktrees"),
        strategy: z.enum(["clone", "reflink", "overlay", "copy"]).optional().describe(
          "How files are stored; chosen for the filesystem by default"
        )
      }),
      run: (c) =>
        Presentation.guard(
          c,
          async () =>
            (await opened(c.options)).create(c.args.name, {
              from: c.options.from,
              detach: c.options.detach,
              directory: c.options.dir,
              strategy: c.options.strategy
            }),
          { render: (made) => ({ human: createdText(made) }) }
        )
    })
    .command("list", {
      aliases: ["ls"],
      description: "List worktrees with their branch and folder",
      mcp: { annotations: { readOnlyHint: true } },
      options: z.object({ root }),
      run: (c) =>
        Presentation.guard(c, async () => (await opened(c.options)).list(), {
          render: (entries) => ({ human: listText(entries) })
        })
    })
    .command("status", {
      description: "Show what each worktree holds that exists nowhere else, and mount any that a restart unmounted",
      mcp: { annotations: { readOnlyHint: false } },
      args: z.object({ name: name.optional() }),
      options: z.object({ root }),
      run: (c) =>
        Presentation.guard(c, async (): Promise<Report> => {
          const worktrees = await opened(c.options)
          const found = await worktrees.status(c.args.name)
          return { storage: await worktrees.storage(), worktrees: found }
        }, { render: (report) => ({ human: statusText(report) }) })
    })
    .command("diff", {
      description: "Show every change since a worktree was created: commits, edits and new files",
      mcp: { annotations: { readOnlyHint: false } },
      args: z.object({ name }),
      options: z.object({
        root,
        stat: z.boolean().default(false).describe("List changed files with line counts instead of the patch"),
        out: z.string().optional().describe("Write the patch to a new file, for `git apply`")
      }),
      run: (c) =>
        Presentation.guard(c, async () => {
          const found = await (await opened(c.options)).diff(c.args.name)
          if (c.options.out !== undefined) {
            const output = resolve(c.options.out)
            await Fs.writeFile(output, found.patch, { flag: "wx" }).catch((cause: NodeJS.ErrnoException) => {
              throw cause.code === "EEXIST"
                ? new CliError.UsageError({ message: `${output} exists. Choose another file for --out` })
                : cause
            })
            return { name: found.name, base: found.base, files: found.files, output }
          }
          return c.options.stat ? { name: found.name, base: found.base, files: found.files } : found
        }, {
          render: (found) => ({
            human: found.files.length === 0
              ? "No changes."
              : "patch" in found
              ? found.patch
              : [
                ...found.files.map((file) => `${file.path}  +${file.added ?? "binary"} -${file.removed ?? "binary"}`),
                ...("output" in found ? [`patch: ${found.output}`] : [])
              ].join("\n")
          })
        })
    })
    .command("clean", {
      aliases: ["remove", "rm"],
      description: "Remove worktrees that hold nothing unsaved; branches with commits stay",
      mcp: { annotations: { readOnlyHint: false } },
      destructive: true,
      args: z.object({ name: name.optional() }),
      options: z.object({
        root,
        all: z.boolean().default(false).describe("Remove every worktree that is unused and holds nothing unsaved"),
        force: z.boolean().default(false).describe("Also delete uncommitted and ignored files; never commits")
      }),
      run: (c) =>
        Presentation.guard(c, async () => {
          if ((c.args.name === undefined) !== c.options.all) {
            throw new CliError.UsageError({ message: "Name one worktree, or pass --all" })
          }
          if (c.options.all && c.options.force) {
            throw new CliError.UsageError({ message: "--force deletes unsaved files, so it needs one worktree's name" })
          }
          const worktrees = await opened(c.options)
          if (c.args.name === undefined) return worktrees.cleanAll()
          const { name: removed } = await worktrees.clean(c.args.name, { force: c.options.force })
          return { removed: [removed], kept: [] }
        }, {
          render: ({ kept, removed }) => ({
            human: [
              ...removed.map((item) => `removed ${item}`),
              ...kept.map((item) => `kept ${item.name}: ${item.reason}`)
            ].join("\n") || "No worktrees."
          })
        })
    })
    .command("gc", {
      aliases: ["prune"],
      description: "Delete what interrupted commands and deleted folders left behind; never a worktree",
      mcp: { annotations: { readOnlyHint: false } },
      options: z.object({
        root,
        dryRun: z.boolean().default(false).describe("Only show what would be deleted")
      }),
      run: (c) =>
        Presentation.guard(c, async () => (await opened(c.options)).gc({ dryRun: c.options.dryRun }), {
          render: (result) => ({ human: collectedText(result) })
        })
    })
}
