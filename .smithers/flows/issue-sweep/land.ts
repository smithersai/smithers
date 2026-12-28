import type * as SecureRandom from "effect/crypto/SecureRandom"
/**
 * Landing one agent's change on `main`: rebase it onto the current `main`,
 * run the tests of the packages it touches, and push it when they pass.
 *
 * The burndown's merge queue calls {@link landChange} for several changes at
 * once: they join the shared FIFO lease before rebasing or checking, and retain
 * it through publication. Every repository write
 * takes the machine-wide VCS lock other landing tools on this Mac share, when
 * it exists. The checks run inside `codex sandbox`, so code the agent wrote
 * can write only its own workspace and has no network.
 */
import { Fault, type FlowRuntime } from "@smthrs/flow"
import { Cause, Deferred, Duration, Effect, Option, Result, Schema, Semaphore } from "effect"
import type * as EffectDigest from "effect/crypto/Digest"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { matchesGlob } from "node:path"
import { fileURLToPath } from "node:url"
import { acquireLock, landHoldMs, type LandLease } from "../land/lock.mjs"
import { awaitHostDisk, workspaceBytes } from "./disk.ts"
import { type Exited, type HostFailed, output, repository, ridingOutages, run, tail, workspaces } from "./host.ts"

export class LandFailed extends Schema.TaggedError<LandFailed>()("issue-sweep/LandFailed", {
  message: Schema.String
}) {}
Fault.register("issue-sweep/LandFailed", "factory")

// ---------------------------------------------------------------------------
// Decisions (pure)
// ---------------------------------------------------------------------------

/** The package directory of a target label: `//a/b:test` is `a/b`, `//:x` is the root, `""`. */
export const packageOf = (label: string): string => label.slice(2, label.indexOf(":"))

/**
 * The packages `files` belong to: for each file, the deepest package directory
 * that contains it. A file only the root package contains selects nothing,
 * because the root package's tests are the whole repository's.
 */
export const packagesOf = (files: ReadonlyArray<string>, packages: ReadonlyArray<string>): ReadonlyArray<string> => {
  const owners = new Set<string>()
  for (const file of files) {
    let owner = ""
    for (const directory of packages) {
      if (directory.length > owner.length && file.startsWith(`${directory}/`)) owner = directory
    }
    if (owner !== "") owners.add(owner)
  }
  return [...owners].sort()
}

/** One declared input as `smthrs index --format json` lists it; `git-diff` inputs carry no path. */
export interface IndexedInput {
  readonly kind: string
  readonly path?: string | undefined
  readonly pattern?: string | undefined
  readonly exclude?: ReadonlyArray<string> | undefined
}

/** One target as `smthrs index --format json` lists it. */
export interface IndexedTarget {
  readonly label: string
  readonly kinds: ReadonlyArray<string>
  /** The exclusive tier (browser and end-to-end suites) that wildcard `test` and `ci` omit. */
  readonly exclusive?: boolean | undefined
  readonly inputs?: ReadonlyArray<IndexedInput> | undefined
}

const isE2ePath = (path: string): boolean => path.split("/").includes("e2e")

/**
 * Whether `file` is one of `target`'s e2e inputs: it matches a declared input
 * whose path or pattern runs through an `e2e` directory (`apps/tui/e2e/**`).
 */
const touchesE2eInput = (target: IndexedTarget, file: string): boolean =>
  (target.inputs ?? []).some((input) => {
    if (input.pattern !== undefined) {
      return isE2ePath(input.pattern) && matchesGlob(file, input.pattern) &&
        !(input.exclude ?? []).some((exclude) => matchesGlob(file, exclude))
    }
    return input.path !== undefined && isE2ePath(input.path) && file === input.path
  })

/**
 * The test targets of the packages `files` touch, in label order.
 *
 * An exclusive target (a browser or end-to-end tier, such as
 * `//apps/tui:e2eTests`) runs only when a changed file is one of its e2e
 * inputs; CI runs every exclusive tier by label on `main`. Ordinary test
 * targets of a touched package always run.
 */
export const testTargets = (
  files: ReadonlyArray<string>,
  index: ReadonlyArray<IndexedTarget>
): ReadonlyArray<string> => {
  const packages = [...new Set(index.map((target) => packageOf(target.label)))]
  const touched = new Set(packagesOf(files, packages))
  return index
    .filter((target) => target.kinds.includes("test") && touched.has(packageOf(target.label)))
    .filter((target) => target.exclusive !== true || files.some((file) => touchesE2eInput(target, file)))
    .map((target) => target.label)
    .sort()
}

/**
 * One target's failure: its label and, when the CLI reported one, the
 * digest of its diagnostic. Two failures are the same only when both match.
 */
export interface Failure {
  readonly label: string
  readonly digest?: string | undefined
}

/** What one `smthrs test` run decided. */
export type Checked =
  | { readonly _tag: "Green" }
  | { readonly _tag: "Red"; readonly failures: ReadonlyArray<Failure> }
  | { readonly _tag: "Broken"; readonly message: string }

// `smthrs test --known-red` names each failure the list does not excuse:
// "newly red, no matching failure in .github/ci-known-red.json: //pkg:test".
const newlyRed = /^newly red\b[^:]*: (\/\/\S+)\s*$/
// It also prints each failure's identity: "observed failure: //pkg:test sha256:...".
const observed = /^observed failure: (\/\/\S+) (\S+)\s*$/

const Refusal = Schema.fromJsonString(Schema.Struct({ code: Schema.String, message: Schema.String }))
const Report = Schema.fromJsonString(Schema.Struct({ ok: Schema.Boolean }))

/**
 * Reads one `smthrs test --format json --known-red ...` run. A run that
 * reported `ok` is green. A `targets_failed` refusal is red, listing the
 * targets the known-red list does not excuse with their failure digests. Anything else, such as a
 * workspace that could not be planned, means the checks never ran.
 */
export const readChecks = (exited: Exited): Checked => {
  // These diagnostics mean the harness could not execute its checks. They
  // must never become an assertion failure a baseline can excuse.
  const diagnostic = `${exited.stdout}\n${exited.stderr}`
  if (
    /\b(?:listen|bind|connect)\s+(?:EPERM|EACCES|EADDRINUSE|ECONNREFUSED)\b|\bspawn\s+[^\n]*\bENOENT\b|\b(?:ENOSPC|EMFILE|ENFILE)\b/
      .test(diagnostic)
  ) {
    return { _tag: "Broken", message: tail(diagnostic) }
  }
  const report = Schema.decodeUnknownOption(Report)(exited.stdout)
  if (exited.code === 0 && Option.isSome(report) && report.value.ok) return { _tag: "Green" }
  const refusal = Schema.decodeUnknownOption(Refusal)(exited.stdout)
  if (Option.isSome(refusal) && refusal.value.code === "targets_failed") {
    const lines = exited.stderr.split("\n").map((line) => line.trim())
    const labels = lines.flatMap((line) => {
      const match = newlyRed.exec(line)
      return match === null ? [] : [match[1]!]
    })
    const digests = new Map(lines.flatMap((line) => {
      const match = observed.exec(line)
      return match === null ? [] : [[match[1]!, match[2]!] as const]
    }))
    if (labels.length > 0) {
      return {
        _tag: "Red",
        failures: [...new Set(labels)].sort().map((label) => ({ label, digest: digests.get(label) }))
      }
    }
    return { _tag: "Broken", message: refusal.value.message }
  }
  return {
    _tag: "Broken",
    message: Option.isSome(refusal)
      ? `${refusal.value.code}: ${refusal.value.message}`
      : `exit ${exited.code}: ${tail(exited.stderr)}`
  }
}

/**
 * The labels whose failures block a landing: the failures on the change that
 * `main` itself does not show. A target that fails on both with the same
 * digest was red before the agent touched anything; a different digest, or
 * one the CLI did not report, is a new failure.
 */
export const blocking = (
  onChange: ReadonlyArray<Failure>,
  onMain: ReadonlyArray<Failure>
): ReadonlyArray<string> => {
  const preexisting = new Set(
    onMain.flatMap((failure) => failure.digest === undefined ? [] : [`${failure.label} ${failure.digest}`])
  )
  return onChange
    .filter((failure) => failure.digest === undefined || !preexisting.has(`${failure.label} ${failure.digest}`))
    .map((failure) => failure.label)
}

/**
 * Files whose code the host runs during an install; a change to one needs a
 * person. pnpm loads `.pnpmfile.mjs`, else `.pnpmfile.cjs`, plus any pnpmfile
 * or config dependency that `.npmrc` or `pnpm-workspace.yaml` names.
 */
export const installHooks = [".pnpmfile.mjs", ".pnpmfile.cjs", ".npmrc", "pnpm-workspace.yaml"]

/**
 * What decides whether a change is good enough to land, or what production and npm receive. No person sees a sweep's
 * change before it reaches `main`, so the sweep never lands one that edits these.
 */
export const isAuthority = (file: string): boolean =>
  file === ".github/ci-known-red.json" ||
  [
    ".github/scripts/",
    ".github/workflows/",
    ".smithers/flows/land/",
    ".smithers/flows/issue-sweep/",
    ".smithers/flows/release/",
    ".smithers/flows/release-support/",
    ".smithers/flows/rollout/"
  ].some((directory) => file.startsWith(directory))

/** Files outside any package whose change can turn every package's tests red. */
export const globalInputs = [
  "pnpm-lock.yaml",
  "package.json",
  "WORKSPACE.ts",
  ".github/ci-known-red.json",
  ...installHooks
]

/**
 * Whether `main` moving by `moved` files invalidates checks that ran the
 * tests of `tested` packages: it touched one of them, a global input, or a
 * docs source when the change's own docs were synced against the old `main`.
 */
export const invalidates = (
  moved: ReadonlyArray<string>,
  tested: ReadonlyArray<string>,
  packages: ReadonlyArray<string>,
  syncedDocs: boolean
): boolean =>
  moved.some((file) => globalInputs.includes(file)) ||
  (syncedDocs && moved.some(isDocsSource)) ||
  packagesOf(moved, packages).some((owner) => tested.includes(owner))

// ---------------------------------------------------------------------------
// The repository (host)
// ---------------------------------------------------------------------------

// The machine-wide lock ~/Smithers-Ops/dispatch/vcs_lock.py takes for this
// checkout. lockf(1) takes the same flock(2) lock.
const lockFile = `${homedir()}/Smithers-Ops/dispatch/locks/smithers.lock`

const fail = (message: string) => new LandFailed({ message })
const asLand = <A, R>(effect: Effect.Effect<A, HostFailed | LandFailed, R>) =>
  Effect.mapError(effect, (error) => error._tag === "issue-sweep/LandFailed" ? error : fail(error.message))

/** A jj command in `workspace`, reading only. */
// jj prints paths relative to the process's directory, so every command runs
// from the workspace root: from anywhere else `diff --name-only` names
// `../smithers-sweep/issue-N/...`, which selects no package and no test.
const jj = (workspace: string, args: ReadonlyArray<string>) =>
  asLand(output("jj", ["-R", workspace, ...args], { cwd: workspace }))

/** The repository-relative paths `change` touches. */
export const changedFiles = (workspace: string, change: string) =>
  Effect.map(
    jj(workspace, ["diff", "--name-only", "-r", change]),
    (text) => text.split("\n").filter((file) => file !== "")
  )

/** A jj command in `workspace` that writes the shared repository, under the VCS lock `lock`. */
// Fetches and pushes ride out network outages; every other write fails at once.
const jjWriteUnder = (lock: string | undefined) => (workspace: string, args: ReadonlyArray<string>) => {
  const write = asLand(
    lock !== undefined && existsSync(lock)
      ? output("lockf", ["-k", "-t", "900", lock, "jj", "-R", workspace, ...args], { cwd: workspace })
      : output("jj", ["-R", workspace, ...args], { cwd: workspace })
  )
  return args[0] === "git"
    ? ridingOutages(write, {
      name: "issue-sweep/jj-network",
      implementationVersion: "jj-network/v1",
      idempotencyKey: JSON.stringify([workspace, args]),
      success: Schema.String,
      error: LandFailed
    })
    : write
}

/** A jj command in `workspace` that writes the shared repository, under the machine-wide VCS lock. */
const jjWrite = jjWriteUnder(lockFile)

const one = (workspace: string, revision: string, template: string) =>
  Effect.map(jj(workspace, ["log", "--no-graph", "-r", revision, "-T", template]), (text) => text.trim())

/** Shared Go build cache every sandbox may write, so Go tests stay warm across issues. */
export const goCache = `${tmpdir()}/issue-sweep-go-build`

/**
 * Runs `command` in `workspace` inside Codex's workspace sandbox: writes only
 * under the workspace and the temporary directory, no network. smthrs
 * contains its own targets behind Unix sockets under /tmp.
 */
export const sandboxed = (workspace: string, command: ReadonlyArray<string>) =>
  run("codex", [
    "sandbox",
    "-P",
    ":workspace",
    "-C",
    workspace,
    "--allow-unix-socket",
    "/private/tmp",
    "--allow-unix-socket",
    "/tmp",
    "--",
    ...command
  ], { cwd: workspace, env: { GOCACHE: goCache } })

/**
 * Installs the workspace's locked dependencies from the local pnpm store.
 *
 * It runs on the host, because pnpm must read and write its store and cache
 * outside the workspace (inside `codex sandbox` it exits 1). Lifecycle
 * scripts are off; the repository's pnpmfile runs, so a change that edits it
 * never reaches an install (see {@link landChange}).
 */
export const install = (workspace: string) =>
  Effect.flatMap(
    run("pnpm", ["install", "--prefer-offline", "--frozen-lockfile", "--ignore-scripts"], { cwd: workspace }),
    (exited) =>
      exited.code === 0
        ? Effect.void
        : Effect.fail(fail(`pnpm install: exit ${exited.code}: ${tail(`${exited.stdout}\n${exited.stderr}`)}`))
  )

const IndexJson = Schema.fromJsonString(Schema.Struct({
  targets: Schema.Array(Schema.Struct({
    label: Schema.String,
    kinds: Schema.Array(Schema.String),
    exclusive: Schema.optional(Schema.Boolean),
    inputs: Schema.Array(Schema.Struct({
      kind: Schema.String,
      path: Schema.optional(Schema.String),
      pattern: Schema.optional(Schema.String),
      exclude: Schema.optional(Schema.Array(Schema.String))
    }))
  }))
}))

/**
 * Lists the workspace's targets. Indexing evaluates the change's WORKSPACE.ts
 * and PACKAGE.ts modules, which are the agent's code, so it runs in the same
 * sandbox as the tests and never on the host.
 */
export const indexTargets = (workspace: string) =>
  asLand(Effect.flatMap(
    sandboxed(workspace, ["pnpm", "exec", "smthrs", "index", "//...", "--format", "json"]),
    (exited) =>
      exited.code === 0
        ? Effect.mapError(
          Schema.decodeUnknownEffect(IndexJson)(exited.stdout),
          (cause) => fail(`smthrs index: ${cause.message}`)
        )
        : Effect.fail(fail(`smthrs index: exit ${exited.code}: ${tail(exited.stderr)}`))
  )).pipe(Effect.map((index) => index.targets))

// The longest one test run may take before the change fails to land.
const checkBudget = Duration.minutes(90)

/**
 * The longest one attempt may validate: the change's tests, its red targets on
 * `main`, and an install, an index and the docs sync around them. The attempt
 * holds the landing lease meanwhile, so the lease is asked for this long.
 */
export const validationBudget = Duration.sum(Duration.times(checkBudget, 2), Duration.minutes(30))

/** Runs `labels`' tests in `workspace`, sandboxed, against the repository's known-red list. */
const test = (workspace: string, labels: ReadonlyArray<string>) =>
  sandboxed(workspace, [
    "pnpm",
    "exec",
    "smthrs",
    "test",
    ...labels,
    "--known-red",
    ".github/ci-known-red.json",
    "--jobs",
    "4",
    "--format",
    "json",
    // The workspace's result cache is the agent's to write: a check that
    // read it would accept a result the agent recorded, not one it earned.
    "--no-cache"
  ]).pipe(
    Effect.map(readChecks),
    Effect.timeoutOrElse({
      duration: checkBudget,
      orElse: () =>
        Effect.succeed<Checked>({
          _tag: "Broken",
          message: `tests did not finish within ${Duration.format(checkBudget)}`
        })
    })
  )

// The workspace kept at a `main` commit for telling a new red from an old one.
// One baseline run at a time uses it.
const baseline = `${workspaces}/baseline`
const baselineTurn = Semaphore.makeUnsafe(1)

/** Runs `labels` on `main` at `revision` in the shared baseline workspace. */
const measureOnMain = (revision: string, labels: ReadonlyArray<string>) =>
  Semaphore.withPermit(
    baselineTurn,
    asLand(Effect.gen(function*() {
      if (!existsSync(baseline)) {
        yield* asLand(awaitHostDisk(workspaceBytes))
        yield* jjWrite(repository, ["workspace", "add", baseline, "--name", "sweep-baseline", "-r", revision])
      } else {
        yield* jjWrite(baseline, ["new", revision])
      }
      yield* install(baseline)
      return yield* test(baseline, labels)
    }))
  )

// How many main commits the baseline file remembers.
const rememberedCommits = 64

// What the baseline file keeps per (commit, label): `false` for green, the
// failure digest for red, `true` for red without one.
type Measured = boolean | string

/**
 * The failures on a `main` commit, measured once per (commit, label).
 *
 * Asking for labels already measured on `commit`, or being measured for
 * another caller, waits for that answer instead of running them again. A
 * green or red answer is kept in memory and, when `file` is given, in that
 * JSON file for the newest {@link rememberedCommits} commits, so a restarted
 * host keeps it. A run that could not decide (`Broken`) fails its callers
 * and is not kept, so a later request retries it. When the caller that runs a
 * measurement is interrupted, the others waiting for it measure again.
 */
export const makeBaselines = <R>(options: {
  readonly file?: string | undefined
  readonly measure: (commit: string, labels: ReadonlyArray<string>) => Effect.Effect<Checked, LandFailed, R>
}) => {
  const read = (): Record<string, Record<string, Measured>> => {
    if (options.file === undefined) return {}
    try {
      const parsed: unknown = JSON.parse(readFileSync(options.file, "utf8"))
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
      return Object.fromEntries(
        Object.entries(parsed).flatMap(([commit, labels]) =>
          typeof labels === "object" && labels !== null
            ? [[
              commit,
              Object.fromEntries(
                Object.entries(labels).filter((entry): entry is [string, Measured] =>
                  typeof entry[1] === "boolean" || typeof entry[1] === "string"
                )
              )
            ]]
            : []
        )
      )
    } catch {
      return {}
    }
  }
  const saved = read()
  const known = new Map<string, Map<string, Deferred.Deferred<Measured, LandFailed>>>()
  for (const [commit, labels] of Object.entries(saved)) {
    known.set(
      commit,
      new Map(
        Object.entries(labels).map(([label, red]) => {
          const answer = Deferred.makeUnsafe<Measured, LandFailed>()
          Deferred.doneUnsafe(answer, Effect.succeed(red))
          return [label, answer]
        })
      )
    )
  }
  const save = (commit: string, answers: Record<string, Measured>) => {
    if (options.file === undefined) return
    const next = { ...saved[commit], ...answers }
    delete saved[commit]
    saved[commit] = next
    for (const old of Object.keys(saved).slice(0, -rememberedCommits)) delete saved[old]
    try {
      writeFileSync(`${options.file}.tmp`, JSON.stringify(saved))
      renameSync(`${options.file}.tmp`, options.file)
    } catch {
      // The file only saves work after a restart; memory still holds the answer.
    }
  }
  // Tells the waiters that nothing went wrong with the baseline, only with the caller that was running it.
  const abandoned = fail("the baseline's caller was interrupted")
  const measured = (
    commit: string,
    labels: ReadonlyArray<string>
  ): Effect.Effect<ReadonlyArray<Failure>, LandFailed, R> =>
    Effect.suspend(() => {
      const answers = known.get(commit) ?? new Map<string, Deferred.Deferred<Measured, LandFailed>>()
      known.set(commit, answers)
      const missing = [...new Set(labels)].filter((label) => !answers.has(label))
      const mine = new Map(missing.map((label) => [label, Deferred.makeUnsafe<Measured, LandFailed>()]))
      for (const [label, answer] of mine) answers.set(label, answer)
      const asked = labels.map((label) => [label, answers.get(label)!] as const)
      const measure = missing.length === 0
        ? Effect.void
        : options.measure(commit, missing).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (exit._tag === "Failure") {
                // A baseline that failed decides nothing: its askers fail, a later ask runs it again.
                const failed = Cause.findErrorOption(exit.cause)
                const error = Option.isSome(failed)
                  ? failed.value
                  : Cause.hasInterruptsOnly(exit.cause)
                  ? abandoned
                  : fail(`baseline on ${commit} did not finish`)
                for (const [label, answer] of mine) {
                  answers.delete(label)
                  Deferred.doneUnsafe(answer, Effect.fail(error))
                }
                return
              }
              const checked = exit.value
              if (checked._tag === "Broken") {
                const error = fail(`baseline on ${commit} did not run: ${checked.message}`)
                for (const [label, answer] of mine) {
                  answers.delete(label)
                  Deferred.doneUnsafe(answer, Effect.fail(error))
                }
                return
              }
              const red = new Map(
                (checked._tag === "Red" ? checked.failures : []).map((
                  failure
                ) => [failure.label, failure.digest ?? true])
              )
              const answered = missing.map((label) => [label, red.get(label) ?? false] as const)
              for (const [label, answer] of answered) Deferred.doneUnsafe(mine.get(label)!, Effect.succeed(answer))
              save(commit, Object.fromEntries(answered))
              for (const old of [...known.keys()].slice(0, -rememberedCommits)) known.delete(old)
            })
          ),
          Effect.ignore
        )
      return Effect.andThen(
        measure,
        Effect.map(
          Effect.forEach(
            asked,
            ([label, answer]) => Effect.map(Deferred.await(answer), (red) => [label, red] as const)
          ),
          (pairs) =>
            pairs.flatMap(([label, red]): ReadonlyArray<Failure> =>
              red === false ? [] : [{ label, digest: red === true ? undefined : red }]
            )
        )
      )
    }).pipe(
      Effect.catch((error) => error === abandoned ? measured(commit, labels) : Effect.fail(error))
    )
  return measured
}

/** The failures of `labels` on `main` at `revision`, measured once per commit and label. */
const redOnMain = makeBaselines({
  file: `${workspaces}/baseline.json`,
  measure: measureOnMain
})

/** Whether `file` is documentation `pnpm docs:sync` generates other files from. */
export const isDocsSource = (file: string) => /(^|\/)docs\//.test(file) && !file.startsWith("apps/")

/**
 * Regenerates the documentation mirrors a change's docs edits feed, folds
 * what changed into the change, and requires `pnpm docs:check` to pass, so
 * a landing never leaves the generated docs behind their sources.
 */
const syncDocs = (workspace: string, change: string, files: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    if (!files.some(isDocsSource)) return
    const synced = yield* asLand(sandboxed(workspace, ["pnpm", "docs:sync"]))
    if (synced.code !== 0) {
      return yield* fail(`pnpm docs:sync for ${change}: exit ${synced.code}: ${tail(synced.stderr)}`)
    }
    if ((yield* jj(workspace, ["diff", "--name-only", "-r", "@"])).trim() !== "") {
      yield* jjWrite(workspace, ["squash", "--from", "@", "--into", change, "-u"])
    }
    const checked = yield* asLand(sandboxed(workspace, ["pnpm", "docs:check"]))
    if (checked.code !== 0) {
      return yield* fail(
        `pnpm docs:check for ${change}: exit ${checked.code}: ${tail(`${checked.stdout}\n${checked.stderr}`)}`
      )
    }
  })

/**
 * What a landing runs besides jj: the seam tests replace. `prepare` installs
 * dependencies and syncs docs, `index` lists the targets, `test` runs labels,
 * and `redOnMain` answers how `labels` already fail on `main` at a commit.
 */
type RetryServices =
  | FlowRuntime.FlowInstance
  | FlowRuntime.FlowRuntime
  | (EffectDigest.Digest | SecureRandom.SecureRandom)

export interface Checks<R = never> {
  readonly prepare: (
    workspace: string,
    change: string,
    files: ReadonlyArray<string>
  ) => Effect.Effect<void, LandFailed, R>
  readonly index: (workspace: string) => Effect.Effect<ReadonlyArray<IndexedTarget>, LandFailed, R>
  readonly test: (workspace: string, labels: ReadonlyArray<string>) => Effect.Effect<Checked, LandFailed, R>
  readonly redOnMain: (
    labels: ReadonlyArray<string>,
    revision: string
  ) => Effect.Effect<ReadonlyArray<Failure>, LandFailed, R>
}

/** The checks a live landing runs, sandboxed, in the change's workspace. */
export const liveChecks: Checks<RetryServices> = {
  prepare: (workspace, change, files) => asLand(Effect.andThen(install(workspace), syncDocs(workspace, change, files))),
  index: indexTargets,
  test: (workspace, labels) => asLand(test(workspace, labels)),
  redOnMain: (labels, revision) => redOnMain(revision, labels)
}

// How many times one change is checked before main moving under it fails it.
const checkAttempts = 6
// Invoke the gate beside the installed sweep, with the candidate only as data.
const reviewTool = fileURLToPath(new URL("../land/review.mjs", import.meta.url))

// How many times the serial step tries to move main for one checked change.
const pushAttempts = 3

/**
 * Builds {@link landChange} over `checks`. Each landing holds the shared FIFO
 * lease from its first fetch through validation and supervised publication.
 * `lock` is the VCS lock file every repository write takes; `beforePush`
 * runs inside that serial step, before `main` moves.
 */
export const makeLander = <R>(options: {
  readonly checks: Checks<R>
  readonly lock?: string | undefined
  readonly landingLock?: string | undefined
  readonly beforePush?: ((change: string) => Effect.Effect<void>) | undefined
}) => {
  const { checks } = options
  const write = jjWriteUnder(options.lock)
  const turn = Semaphore.makeUnsafe(1)
  const landedAs = (workspace: string, change: string) => one(workspace, `${change} & ::main@origin`, "commit_id")
  const rebase = (workspace: string, change: string, main: string) =>
    Effect.gen(function*() {
      yield* write(workspace, ["rebase", "-s", change, "-d", main])
      if ((yield* one(workspace, change, `if(conflict, "conflict", "")`)) !== "") {
        return yield* fail(`change ${change} conflicts with main ${main.slice(0, 12)}`)
      }
    })

  /**
   * The serial step: moves `main` to `change`, checked on `tested`. When
   * `main` moved since, it rebases without checking again unless the new
   * commits {@link invalidates} the checks; then it answers `undefined`.
   */
  const push = (
    lease: LandLease,
    workspace: string,
    change: string,
    tested: string,
    check: { readonly packages: ReadonlyArray<string>; readonly all: ReadonlyArray<string>; readonly docs: boolean }
  ) =>
    Semaphore.withPermit(
      turn,
      Effect.gen(function*() {
        let base = tested
        for (let attempt = 1; attempt <= pushAttempts; attempt++) {
          yield* write(workspace, ["git", "fetch"])
          const landed = yield* landedAs(workspace, change)
          if (landed !== "") return landed
          const main = yield* one(workspace, "main@origin", "commit_id")
          if (main !== base) {
            const moved = yield* jj(workspace, ["diff", "--name-only", "--from", base, "--to", main])
            const files = moved.split("\n").filter((file) => file !== "")
            if (invalidates(files, check.packages, check.all, check.docs)) return undefined
            yield* rebase(workspace, change, main)
            base = main
          }
          yield* Effect.try({ try: () => lease.check(), catch: (error) => fail(String(error)) })
          if (options.beforePush !== undefined) yield* options.beforePush(change)
          const candidate = yield* one(workspace, change, "commit_id")
          yield* output("node", [reviewTool, "--require", candidate, main], { cwd: workspace }).pipe(
            Effect.mapError((error) => fail(error.message))
          )
          yield* Effect.try({ try: () => lease.check(), catch: (error) => fail(String(error)) })
          // Only a fast-forward may move main; a refusal means main moved again.
          const moved = yield* Effect.result(write(workspace, ["bookmark", "set", "main", "-r", candidate]))
          if (Result.isFailure(moved)) continue
          const pushed = yield* Effect.result(Effect.tryPromise({
            try: () =>
              options.lock !== undefined && existsSync(options.lock)
                ? lease.push("lockf", [
                  "-k",
                  "-t",
                  "900",
                  options.lock,
                  "jj",
                  "-R",
                  workspace,
                  "git",
                  "push",
                  "-b",
                  "main"
                ], { cwd: workspace, stream: true })
                : lease.push("jj", ["-R", workspace, "git", "push", "-b", "main"], { cwd: workspace, stream: true }),
            catch: (error) => fail(String(error))
          }))
          // A publication decision is single-use. A failed push needs a fresh
          // FIFO ticket and fresh validation, outside this lease's scope.
          if (Result.isSuccess(pushed)) return yield* one(workspace, change, "commit_id")
          // Every workspace shares this bookmark: left on the unpushed commit, it would block their landings.
          yield* Effect.ignore(
            write(workspace, ["bookmark", "set", "main", "-r", "main@origin", "--allow-backwards"])
          )
          return undefined
        }
        return undefined
      })
    )

  /**
   * Lands the change `change` (a jj change id) from `workspace` on `main`,
   * and answers the landed commit id.
   *
   * The checks run under the shared FIFO lease. If a pusher outside the queue
   * moves `main` meanwhile, the
   * change is rebased and pushed without checking again unless the new
   * commits touched a package whose tests it ran (see {@link invalidates}).
   * Re-landing a change `main` already contains answers its commit, so a
   * round replayed after a crash never pushes twice. A conflict, a red test
   * the known-red list and `main` do not explain, or checks that cannot run
   * fail with {@link LandFailed} and leave the change in the repository for
   * inspection.
   */
  return (workspace: string, change: string) =>
    Effect.gen(function*() {
      for (let attempt = 1; attempt <= checkAttempts; attempt++) {
        const pushed = yield* Effect.acquireUseRelease(
          Effect.interruptible(Effect.tryPromise({
            try: (signal) =>
              acquireLock(
                options.landingLock ?? process.env.SMITHERS_LAND_LOCK ??
                  `${homedir()}/smithers-builders/main-push.lock`,
                { signal, maxHoldMs: landHoldMs(Duration.toMillis(validationBudget)) }
              ),
            catch: (error) => fail(String(error))
          })),
          (lease) =>
            Effect.gen(function*() {
              yield* write(workspace, ["git", "fetch"])
              const landed = yield* landedAs(workspace, change)
              if (landed !== "") return { landed }
              const main = yield* one(workspace, "main@origin", "commit_id")
              yield* rebase(workspace, change, main)
              const files = yield* changedFiles(workspace, change)
              if (files.length === 0) return yield* fail(`change ${change} is empty on main ${main.slice(0, 12)}`)
              const hooks = files.filter((file) => installHooks.includes(file))
              if (hooks.length > 0) {
                return yield* fail(`change ${change} edits install hooks (${hooks.join(" ")}); land it by hand`)
              }
              const authority = files.filter(isAuthority)
              if (authority.length > 0) {
                return yield* fail(
                  `change ${change} edits what decides a landing or a release (${authority.join(" ")}); land it by hand`
                )
              }
              yield* checks.prepare(workspace, change, files)
              const index = yield* checks.index(workspace)
              const labels = testTargets(files, index)
              if (labels.length === 0) return yield* fail(`no test targets selected for change ${change}`)
              const checked = yield* checks.test(workspace, labels)
              if (checked._tag === "Broken") {
                return yield* fail(`checks did not run for ${change}: ${checked.message}`)
              }
              if (checked._tag === "Red") {
                const red = checked.failures.map((failure) => failure.label)
                const blockers = blocking(checked.failures, yield* checks.redOnMain(red, main))
                if (blockers.length > 0) return yield* fail(`checks red for ${change}: ${blockers.join(" ")}`)
              }
              return {
                main,
                check: {
                  packages: [...new Set(labels.map(packageOf))],
                  all: [...new Set(index.map((target) => packageOf(target.label)))],
                  docs: files.some(isDocsSource)
                }
              }
            }).pipe(
              Effect.timeoutOrElse({
                duration: validationBudget,
                orElse: () =>
                  Effect.fail(fail(`checks for ${change} did not finish within ${Duration.format(validationBudget)}`))
              }),
              Effect.flatMap((validated) =>
                "landed" in validated
                  ? Effect.succeed(validated.landed)
                  : push(lease, workspace, change, validated.main, validated.check)
              )
            ),
          (lease) => Effect.promise(() => lease())
        )
        if (pushed !== undefined) return pushed
      }
      return yield* fail(`main kept moving; ${change} not landed after ${checkAttempts} checks`)
    })
}

/** Lands one change with the live checks under the machine-wide VCS lock; see {@link makeLander}. */
export const landChange = makeLander({ checks: liveChecks, lock: lockFile })
