/**
 * What a local line reports as blocked: every blocked required check of a revision, each with the remedy for its
 * kind of blocker, and the line-wide blockers `status` shows.
 *
 * @since 1.0.0
 */

import type { Obligation } from "../chain/index.ts"
import { requiredOf } from "../chain/index.ts"
import type { Issue } from "./Wire.ts"

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

/** The remedy for one blocker kind; the detail after the first `:` names what it needs. */
const REMEDIES: Readonly<Record<string, (detail: string) => string>> = {
  secret: (name) => `Run it on Smithers Cloud; local runs get no secrets (${name}).`,
  runs_on: (machine) => `Run smithers-ci on a ${machine} machine.`,
  unsupported_action: (action) => `Replace ${action} with a run step.`,
  unsupported_setup: (setup) => `Remove the ${setup.replace(/:([^:]*)$/, " input $1")}.`,
  setup_toolchain_required: (setup) => `Install ${setup.replace(/^.*:/, "")} on this machine.`,
  missing_tool: (tool) => `Install ${tool} on this machine.`,
  reusable_workflow: () => "Inline the reusable workflow's steps.",
  needs_missing: (job) => `Declare the job ${job}.`,
  shell: () => "Use bash or sh.",
  expression: () => "Write the value out in the workflow.",
  publish_step: () => "Move the publish step to a job of its own.",
  write_permissions: () => "Move the write step to a job of its own.",
  deployment_environment: () => "Move the deployment to a job of its own.",
  no_runnable_steps: () => "Add a run step.",
  malformed_workflow: () => "Fix the workflow's YAML.",
  malformed_job: () => "Fix the job's YAML.",
  malformed_needs: () => "Fix the job's needs.",
  malformed_manifest: () => "Fix package.json.",
  unexplained_disappearance: () => "Restore the check or remove it in its own commit."
}

/**
 * The remedy for a blocker such as `runs_on:windows-latest` or `secret:TOKEN,shell:pwsh`: one sentence per kind, in
 * the order found.
 *
 * @category blockers
 * @since 1.0.0
 * @throws {never}
 */
export const remedyOf = (blocker: string): string => {
  const sentences = blocker.split(",").map((part) => {
    const at = part.indexOf(":")
    const kind = at < 0 ? part : part.slice(0, at)
    return REMEDIES[kind]?.(part.slice(at + 1)) ?? "Install what the check needs."
  })
  return [...new Set(sentences)].join(" ")
}

/**
 * One issue per blocked required obligation, each blocker once.
 *
 * @category blockers
 * @since 1.0.0
 * @throws {never}
 */
export const blockedChecks = (obligations: ReadonlyArray<Obligation>): ReadonlyArray<Issue> => {
  const blockers = requiredOf(obligations).flatMap((obligation) =>
    obligation.blocker === null ? [] : [obligation.blocker]
  )
  return [...new Set(blockers)].map((blocker) => ({
    code: "blocked_check",
    message: clip(blocker, 512),
    remedy: remedyOf(blocker)
  }))
}

/**
 * The issue of a repository with no commit yet: the line waits for its first one.
 *
 * @category blockers
 * @since 1.0.0
 */
export const NO_COMMITS: Issue = {
  code: "no_commits",
  message: "The repository has no commits yet.",
  remedy: "Commit, then run smithers-ci sync."
}
