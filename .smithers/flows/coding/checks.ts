/** Revision checks are ordinary actions over Plue's read-only JJ tree export. */
import { Action, Flow, Interpreter } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import * as Executable from "@smthrs/registry/Executable"
import { Cause, Clock, Effect, Exit, Layer, Path, Schema, Semaphore } from "effect"
import * as Jj from "../../../packages/smithers/flows/jj/src/Jj.ts"
import type { CommandReceipts, CommandResult } from "./command-receipts.ts"
import {
  changedSourceFiles,
  contained,
  type ImmutableSourceOptions,
  outputTailBytes,
  runSourceProcess,
  sourceFileIdentities,
  withImmutableSource
} from "./immutable-source.ts"
import { Check, checkInputDigest, CodingError, type Finding, Implementation, Receipt, reviewBase } from "./schema.ts"

/** A command as a person types it; an argument with spaces or quotes is quoted. */
const commandLine = (argv: ReadonlyArray<string>) =>
  argv.map((arg) => /^[\w@%+=:,./-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(" ")
type Tail = { readonly text: string; readonly cut: boolean }

/**
 * What a failing command check hands its repair: the check's id and command
 * in the message, and the redacted end of each stream it wrote in `output`.
 * The message stays free of output so the same failure twice still stalls.
 */
export const failedCheckFinding = (input: {
  readonly check: Pick<Check, "id" | "target">
  readonly argv: ReadonlyArray<string>
  readonly exitCode: number
  readonly stdout: Tail
  readonly stderr: Tail
  readonly owner: string
  readonly sourceCommitId: string
}): Finding => {
  const where = input.check.target === "." ? "" : ` on ${input.check.target}`
  const streams = ([["stderr", input.stderr], ["stdout", input.stdout]] as const)
    .filter(([, tail]) => tail.text.trim() !== "")
    .map(([name, tail]) =>
      `${name}${tail.cut ? ` (last ${outputTailBytes / 1024} KiB)` : ""}:\n${tail.text.replace(/\s+$/, "")}`
    )
  return {
    owner: input.owner,
    sourceCommitId: input.sourceCommitId,
    message: `Check ${input.check.id}${where} failed: \`${
      commandLine(input.argv)
    }\` exited with code ${input.exitCode}`,
    ...(streams.length === 0 ? {} : { output: streams.join("\n\n") })
  }
}

/** The registered Markdown flow's verified body, never an agent's check result. */
const Command = Schema.Struct({
  argv: Schema.NonEmptyArray(Schema.NonEmptyString),
  cwd: Schema.String,
  timeoutMs: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(3_600_000)),
  // Pinned command metadata, never a guess from output or an agent's verdict.
  infraExitCodes: Schema.optionalKey(Schema.Array(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(255))
  ))
})
const Input = Schema.Struct({ implementation: Implementation, check: Check })

export const CheckCommand = Action.make("coding/check-command", {
  // Replaces implicit recovery defaults: the command owns an immutable export.
  tier: "sealed",
  idempotencyKey: undefined,
  // Invocation includes the pinned body, so command changes change action keys.
  payload: Executable.Invocation,
  success: Receipt,
  error: CodingError,
  nondeterministic: true
})
export const checkDelegate = Flow.make("coding/CommandCheck", {
  payload: Executable.Invocation,
  success: Receipt,
  error: CodingError,
  body: Node.capture({}, (invocation) => CheckCommand.call(invocation))
})

export type CheckHostOptions = ImmutableSourceOptions & {
  /** Installed host audit, outside repository output and its immutable export. */
  readonly commandReceipts?: CommandReceipts | undefined
  /** Optional deployment resource limit; ordinary checks may run concurrently. */
  readonly concurrency?: number
}
const invalid = (message: string) => new CodingError({ code: "invalid_receipt", message })

/** One path of a `diff --git` header. {@link Jj.Jj} quotes a path that holds a space, a quote, a backslash or a control character. */
const headerSide = String.raw`"[ab]/(?:[^"\\]|\\.)*"|[ab]/[^ "]+`
const patchHeader = new RegExp(`^diff --git (${headerSide}) (${headerSide})$`)
const escaped: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t" }
const headerPath = (side: string) =>
  (side.startsWith("\"")
    ? side.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, code: string) =>
      escaped[code] ?? (code.length === 3 ? String.fromCharCode(Number.parseInt(code, 8)) : code))
    : side).slice(2)

/**
 * Every path a git patch touches, sorted: both sides of a rename or copy, a
 * deleted file, and a file whose only change is its mode. `undefined` when a
 * header cannot be read, so a caller never takes a partial list for the whole.
 */
export const patchPaths = (patch: string): ReadonlyArray<string> | undefined => {
  const paths = new Set<string>()
  for (const line of patch.split("\n")) {
    // Hunk lines start with a space, +, - or a backslash, so this is a header.
    if (!line.startsWith("diff --git ")) continue
    const sides = patchHeader.exec(line)
    if (sides === null) return undefined
    paths.add(headerPath(sides[1]!)).add(headerPath(sides[2]!))
  }
  return [...paths].sort()
}

/**
 * The files the Change really touches, read from its immutable commits. The
 * agent's own `writes` report is commentary: a file it forgot to name must
 * still select its targets. Only a head with no single commit below it falls
 * back to the declared paths, since nothing says what it applies to.
 */
const changedFiles = (implementation: Implementation) =>
  Effect.gen(function*() {
    const base = reviewBase(implementation)
    if (base === undefined) return implementation.writes
    const patch = yield* (yield* Jj.Jj).diff(base, implementation.head.commitId).pipe(Effect.mapError((error) =>
      new CodingError({
        code: "execution",
        message: `The check could not read the implementation diff: ${error.message.slice(0, 512)}`
      })
    ))
    return patchPaths(patch) ?? (yield* invalid("The implementation diff names a file the check cannot read"))
  })

/** What a command receipt says about a command that produced no result. */
const endedWithout = (cause: Cause.Cause<unknown>) => {
  const reason = Cause.squash(cause)
  return (reason instanceof Error ? reason.message : String(reason)).slice(0, 2_048)
}

/** Supply this layer to the existing native action table and register checkDelegate. */
export const checkLayers = (options: CheckHostOptions) => {
  // Each check owns an exported tree, dependency install and build processes.
  // The deploying host owns its resource limit; standalone compositions retain
  // concurrent owner feedback, including cancellation of unrelated checks.
  const checks = options.concurrency === undefined ? undefined : Semaphore.makeUnsafe(options.concurrency)
  return Layer.mergeAll(
    Interpreter.layer(checkDelegate),
    CheckCommand.toLayer((invocation) =>
      Effect.gen(function*() {
        const { implementation, check } = yield* Schema.decodeUnknownEffect(Input)(invocation.input)
          .pipe(Effect.mapError(() => invalid("Check input must identify the implemented revision and declared check")))
        if (invocation.flow !== check.flow) return yield* invalid("The registered check flow does not match the plan")
        // MarkdownFlow appends resource context and encoded arguments after the
        // verified body. This recipe's declaration is the first nonempty JSON line.
        const command = yield* Effect.try({
          try: () => JSON.parse(invocation.prompt.trimStart().split(/\r?\n/, 1)[0] ?? "") as unknown,
          catch: () => invalid("The registered check body must be a JSON command declaration")
        }).pipe(
          Effect.flatMap((value) => {
            if (
              typeof value === "object" && value !== null && "argv" in value && Array.isArray(value.argv) &&
              value.argv.length === 0
            ) {
              return Effect.fail(
                new CodingError({
                  code: "check_configuration",
                  message: "no checks detected: configure an executable build command"
                })
              )
            }
            return Schema.decodeUnknownEffect(Command)(value).pipe(
              Effect.mapError(() =>
                invalid("The registered check body needs argv, relative cwd and a bounded timeoutMs")
              )
            )
          }),
          Effect.mapError((error) =>
            error instanceof CodingError
              ? error
              : invalid("The registered check body needs argv, relative cwd and a bounded timeoutMs")
          )
        )
        const fs = options.fs, path = yield* Path.Path
        if (!path.isAbsolute(command.argv[0]) && options.environment?.PATH === undefined) {
          return yield* invalid(
            "A relative check executable requires a host-supplied PATH; otherwise use an absolute executable"
          )
        }
        if (path.isAbsolute(command.cwd) || command.cwd.split(/[\\/]/).includes("..")) {
          return yield* invalid("Check cwd must remain inside the exported source tree")
        }
        const files = yield* changedFiles(implementation)
        // The Change's files, one per line, so a check can select only the
        // targets they affect (checks/affected-*).
        if (files.some((file) => file.includes("\n"))) {
          return yield* invalid("A changed path contains a line break; the check cannot name it")
        }
        const record = yield* (options.commandReceipts?.begin(command.argv) ?? Effect.succeed(undefined))
        let recorded = false
        const complete = (result: CommandResult) =>
          Effect.suspend(() => {
            if (record === undefined || recorded) return Effect.void
            recorded = true
            return record(result)
          })
        return yield* withImmutableSource(options, implementation.head, (tree, root) =>
          Effect.gen(function*() {
            const cwd = yield* fs.realPath(path.resolve(root, command.cwd))
            if (!contained(root, cwd, path)) {
              return yield* invalid("Check cwd resolves outside its immutable source export")
            }
            const environment = { ...options.environment, SMITHERS_CHECK_FILES: files.join("\n") }
            const originalFiles = yield* sourceFileIdentities(fs, root)
            const startedAt = yield* Clock.currentTimeMillis
            const execution = yield* runSourceProcess({ ...options, environment }, command.argv, cwd, command.timeoutMs)
              .pipe(Effect.result)
            const passed = execution._tag === "Success" && execution.success.exitCode === 0
            const fault = execution._tag === "Success" && command.infraExitCodes?.includes(execution.success.exitCode)
              ? "infra" as const
              : "factory" as const
            // The command's own result, recorded before anything below can refuse it.
            if (execution._tag === "Success") yield* complete({ ...execution.success, ...(passed ? {} : { fault }) })
            const changedPaths = yield* changedSourceFiles(fs, root, originalFiles)
            if (changedPaths.length > 0) {
              // Move the failed export out of the scoped temporary directory.
              // Never restore tracked bytes or hand this failure to repair/replan.
              const retained = yield* fs.makeTempDirectory({
                prefix: "modified-",
                directory: options.sourceDirectory ?? path.join(options.repositoryPath, ".jj", "smithers-checks")
              })
              const evidence = path.join(retained, "source")
              const exists = yield* fs.exists(root)
              if (exists) yield* fs.rename(root, evidence)
              else yield* fs.makeDirectory(evidence)
              yield* fs.writeFileString(
                path.join(retained, "failure.json"),
                JSON.stringify({
                  code: "check_modified_tree",
                  checkId: check.id,
                  changedPaths,
                  sourceRemoved: !exists
                })
              )
              return yield* new CodingError({
                code: "check_modified_tree",
                message: `Check ${check.id} modified tracked files; output retained at ${evidence}`
              })
            }
            if (execution._tag === "Failure") return yield* Effect.fail(execution.failure)
            const result = execution.success
            const finishedAt = yield* Clock.currentTimeMillis
            return {
              checkId: check.id,
              target: check.target,
              tier: check.tier,
              change: implementation.change,
              commitId: tree.commitId,
              treeId: tree.treeId,
              inputDigest: checkInputDigest(implementation, check),
              status: passed ? "passed" as const : "failed" as const,
              ...(passed ? {} : { fault }),
              startedAt,
              finishedAt,
              evidence: JSON.stringify({
                argv: command.argv,
                cwd: command.cwd,
                exitCode: result.exitCode,
                stdout: result.stdout.text,
                stderr: result.stderr.text,
                truncated: result.stdout.truncated || result.stderr.truncated,
                fileCount: tree.fileCount
              }),
              // The finding reuses this run's captured output; the check never runs twice.
              findings: passed || fault === "infra" ?
                [] :
                [failedCheckFinding({
                  check,
                  argv: command.argv,
                  exitCode: result.exitCode,
                  stdout: result.stdout.tail,
                  stderr: result.stderr.tail,
                  owner: implementation.change,
                  sourceCommitId: tree.commitId
                })]
            }
          })).pipe(
            // A command that never returned a result (a failed export, a timeout,
            // an interrupted check) still ends its receipt, or it reads as running.
            Effect.onExit((exit) =>
              Exit.isSuccess(exit) ? Effect.void : complete({
                stderr: {
                  text: Cause.hasInterruptsOnly(exit.cause) ? "The check was interrupted" : endedWithout(exit.cause)
                },
                fault: "infra"
              }).pipe(Effect.catch((error) =>
                Effect.logWarning("A check's command receipt was not completed", { check: check.id, error })
              ))
            )
          )
      }).pipe(
        Effect.scoped,
        (effect) => checks === undefined ? effect : checks.withPermits(1)(effect),
        Effect.mapError((error) =>
          error instanceof CodingError ? error : new CodingError({
            code: "execution",
            message: "Revision check could not execute or finish its temporary source cleanup" +
              (error instanceof Error ? `: ${error.message.slice(0, 2_048)}` : "")
          })
        )
      )
    )
  )
}
