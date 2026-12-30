/**
 * Identify required GitHub Actions commands and the targets they select.
 *
 * The parser returns a boolean for a literal and strings for expression and
 * quoted forms of `continue-on-error`. Checking only the boolean `true`
 * misses expressions such as `${{ matrix.advisory }}`. Required jobs carry
 * no `continue-on-error` key, on the job or any step.
 */

import { posix } from "node:path"

/** Where `job` sets `continue-on-error`, as `job` or `step <name or index>`; empty for a required job. */
export const advisoryFlags = (job) => [
  ...(job["continue-on-error"] === undefined ? [] : ["job"]),
  ...(job.steps ?? []).flatMap((step, index) =>
    step["continue-on-error"] === undefined ? [] : [`step ${step.name ?? step.id ?? index}`]
  )
]

/**
 * A recursive pattern can name a single target. Only an explicit name opts into
 * exclusive targets, including the reliability job's `//packages/...:faults`.
 */
export const selects = (pattern, pkg, name, exclusive = false) => {
  if (pattern === `//${pkg}:${name}`) return true
  if (pattern === `//${pkg}:*`) return !exclusive
  const recursive = /^\/\/(?:(.+)\/)?\.\.\.(?::([^:/]+))?$/.exec(pattern)
  if (!recursive) return false
  const [, base, target] = recursive
  if (target === undefined ? exclusive : target !== name) return false
  return base === undefined || pkg === base || pkg.startsWith(`${base}/`)
}

// A literal false can appear as a YAML boolean, a string or a GitHub expression.
const disabled = (entry) => /^(?:\$\{\{\s*)?false(?:\s*\}\})?$/i.test(String(entry.if).trim())

/** Read literal commands. Ignore advisory jobs, disabled steps, pipelines and swallowed failures. */
export const requiredCommands = (workflow) =>
  Object.values(workflow.jobs)
    .filter((job) => !disabled(job) && advisoryFlags(job).length === 0)
    .flatMap((job) => (job.steps ?? []).map((step) => ({
      ...step,
      folder: step["working-directory"] ?? job.defaults?.run?.["working-directory"] ??
        workflow.defaults?.run?.["working-directory"] ?? "."
    })))
    .filter((step) => !disabled(step) && !/(?:^\s*set\s+\+e\b|<<)/m.test(step.run ?? ""))
    .flatMap((step) =>
      (step.run ?? "").replaceAll("\\\n", " ").split("\n").map((line) => {
        const text = line.trim().replace(/^(?:\w+=\S+\s+)+/, "").replace(/\s+/g, " ").split(/\s+#/)[0]
        // Only count standalone invocations. A list, pipeline or background
        // command can report success even when the suite fails.
        const command = /[|;&]/.test(text) || /(?:^| )--(?:plan|dry-run|help|list|version)(?:[= ]|$)/.test(text) ? "" : text
        const dir = /^pnpm --dir (\S+)/.exec(command)?.[1]
        const folder = dir === undefined ? step.folder : posix.isAbsolute(dir) ? dir : posix.join(step.folder, dir)
        return { command, folder }
      }).filter(({ command }) => command !== "")
    )

/** Labels passed to the test runner, excluding references in messages, build steps and lint steps. */
export const testLabels = (command) => {
  const labels = /^(?:pnpm exec )?smthrs (?:ci|test)((?: '\/\/[^']+')+)(?= |$)/.exec(command)?.[1] ?? ""
  return [...labels.matchAll(/'([^']+)'/g)].map((label) => label[1])
}
