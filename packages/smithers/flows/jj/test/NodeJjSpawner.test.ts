import * as Redacted from "effect/Redacted"
/**
 * `NodeJj.layerSpawner`, driven against a stand-in `jj` at an explicit path.
 *
 * The layer exists so a host that contains what it spawns contains jj too: a
 * `jj` child started around the host's spawner leads no process group the host
 * recorded, is in no `ProcessLedger`, and is never reaped. What has to be true
 * of it is that routing jj through a spawner changes NOTHING a caller can
 * observe: the same commands, the same stdout, and the same classified errors
 * as the self-spawning layer. These cases run a real `jj` shim through a real
 * spawner adapter and check exactly that.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as PlatformError from "effect/PlatformError"
import type * as EffectChildProcess from "effect/process/ChildProcess"
import {
  ChildProcessSpawner,
  ExitCode,
  make as makeSpawner,
  makeHandle,
  ProcessId
} from "effect/process/ChildProcessSpawner"
import * as Sink from "effect/Sink"
import * as Stream from "effect/Stream"
import * as TestClock from "effect/testing/TestClock"
import { execFileSync, spawn } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Jj } from "../src/Jj.ts"
import * as NodeJj from "../src/node/NodeJj.ts"
import { budgeted } from "./budgeted.ts"
import { compileFixture } from "./compileFixture.ts"
import { inTemporaryDirectory } from "./inTemporaryDirectory.ts"

const script = `#!/bin/sh
case "$1" in
  --version) echo "jj 0.39.0"; exit 0 ;;
  restore) echo "Warning: Refused to snapshot some files:" 1>&2; exit 0 ;;
  status) echo "the working copy is clean"; exit 0 ;;
  root) pwd; exit 0 ;;
  op) echo "0123abcd"; exit 0 ;;
  diff) echo "Error: Revision not found" 1>&2; exit 1 ;;
  *) exit 0 ;;
esac
`

/** A second binary, reachable only by name, for the override case. */
const overrideScript = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "jj 0.39.0"; exit 0; fi
echo "answered by the override"
exit 0
`

const directory = mkdtempSync(join(tmpdir(), "flows-jj-spawner-"))
writeFileSync(join(directory, "jj"), script)
chmodSync(join(directory, "jj"), 0o755)
const overrideBinary = join(directory, "override-jj")
writeFileSync(overrideBinary, overrideScript)
chmodSync(overrideBinary, 0o755)
const oldBinary = join(directory, "old-jj")
writeFileSync(oldBinary, "#!/bin/sh\necho \"jj 0.38.0\"\n")
chmodSync(oldBinary, 0o755)

// The adapter honours SMITHERS_JJ_PATH, so a developer who has one set would
// otherwise change which binary these cases spawn.
const previousJj = process.env.SMITHERS_JJ_PATH
beforeEach(() => {
  process.env.SMITHERS_JJ_PATH = join(directory, "jj")
})
afterEach(() => {
  if (previousJj === undefined) delete process.env.SMITHERS_JJ_PATH
  else process.env.SMITHERS_JJ_PATH = previousJj
})

const jjInstalled = (() => {
  try {
    execFileSync("jj", ["--version"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
})()

const encode = (text: string) => Stream.make(new TextEncoder().encode(text))

/**
 * A `ChildProcessSpawner` over `node:child_process`.
 *
 * `@smthrs/jj` does not depend on a platform bundle, so the adapter is written
 * out here rather than imported. It is deliberately the smallest real one: it
 * starts the process, collects both streams, and reports the exit code.
 */
const spawnerWithPath = (path: string, calls: Array<EffectChildProcess.StandardCommand> = [], executable?: string) =>
  Layer.succeed(ChildProcessSpawner)(
    makeSpawner((command: EffectChildProcess.Command) =>
      Effect.sync(() => {
        const standard = command as EffectChildProcess.StandardCommand
        calls.push(standard)
        const child = spawn(
          executable ?? standard.command,
          standard.args.map((arg) => Redacted.isRedacted(arg) ? Redacted.value(arg) : arg),
          {
            cwd: standard.options.cwd,
            stdio: ["ignore", "pipe", "pipe"],
            env: { ...process.env, PATH: path }
          }
        )
        let stdout = ""
        let stderr = ""
        child.stdout?.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8")
        })
        child.stderr?.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8")
        })
        const finished = new Promise<number>((resolve) => child.on("close", (code) => resolve(code ?? 1)))
        const settled = Effect.promise(() => finished)
        return makeHandle({
          pid: ProcessId(child.pid ?? 0),
          exitCode: Effect.map(settled, (code) => ExitCode(code)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          stdin: Sink.drain,
          stdout: Stream.unwrap(Effect.map(settled, () => encode(stdout))),
          stderr: Stream.unwrap(Effect.map(settled, () => encode(stderr))),
          all: Stream.unwrap(Effect.map(settled, () => encode(stdout + stderr))),
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void)
        })
      })
    )
  )

const realSpawner = spawnerWithPath(directory)

/**
 * A spawner whose child never stops talking.
 *
 * No process is started: the ceiling is a property of how the adapter reads a
 * handle's streams, and eighty mebibytes of scripted output reaches it faster
 * than a real child could produce them.
 */
const flood = Layer.succeed(ChildProcessSpawner)(
  makeSpawner((command) =>
    Effect.sync(() => {
      const version = (command as EffectChildProcess.StandardCommand).args.includes("--version")
      const chunk = new Uint8Array(1024 * 1024).fill("x".charCodeAt(0))
      return makeHandle({
        pid: ProcessId(0),
        exitCode: Effect.succeed(ExitCode(0)),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout: version ? encode("jj 0.39.0") : Stream.fromIterable(Array.from({ length: 80 }, () => chunk)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void)
      })
    })
  )
)

/** A spawner that reports what a host reports for a binary that is not there. */
const missingBinary = (allowVersion = false) =>
  Layer.effect(
    ChildProcessSpawner,
    Effect.map(ChildProcessSpawner, (real) =>
      makeSpawner((command) =>
        allowVersion && (command as EffectChildProcess.StandardCommand).args.includes("--version")
          ? real.spawn(command)
          : Effect.fail(
            PlatformError.systemError({ _tag: "NotFound", module: "ChildProcess", method: "spawn", description: "jj" })
          )
      ))
  ).pipe(Layer.provide(realSpawner))

/** What `@smthrs/platform-node`'s supervisor reports when a loaded machine starts a process too late. */
const busy = (command: string) =>
  PlatformError.systemError({
    _tag: "TimedOut",
    module: "ChildProcess",
    method: "spawn",
    pathOrDescriptor: command,
    description: "The machine was too busy to start the process within 5 s"
  })

/**
 * A host spawner that answers the version probes in order with `answers`, then
 * spawns for real once they run out. `probes` counts every version spawn, and
 * a hung probe's cleanup runs `cleanup` before its interruption completes.
 */
const versionAnswers = (
  answers: ReadonlyArray<"busy" | "denied" | "hang">,
  probes: { count: number },
  cleanup: Effect.Effect<void> = Effect.void
) =>
  Layer.effect(
    ChildProcessSpawner,
    Effect.map(ChildProcessSpawner, (real) =>
      makeSpawner((command) => {
        const standard = command as EffectChildProcess.StandardCommand
        if (!standard.args.includes("--version")) return real.spawn(command)
        const answer = answers[probes.count++]
        if (answer === undefined) return real.spawn(command)
        if (answer === "busy") return Effect.fail(busy(standard.command))
        if (answer === "denied") {
          return Effect.fail(
            PlatformError.systemError({ _tag: "PermissionDenied", module: "ChildProcess", method: "spawn" })
          )
        }
        // A process that never starts answering: only the probe's own budget ends it.
        return Effect.as(
          Effect.addFinalizer(() => cleanup),
          makeHandle({
            pid: ProcessId(0),
            exitCode: Effect.never,
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            stdin: Sink.drain,
            stdout: Stream.never,
            stderr: Stream.never,
            all: Stream.never,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.never,
            unref: Effect.succeed(Effect.void)
          })
        )
      }))
  ).pipe(Layer.provide(realSpawner))

const run = <A, E>(effect: Effect.Effect<A, E, Jj>, spawner: Layer.Layer<ChildProcessSpawner>) =>
  Effect.provide(effect, Layer.provide(budgeted(NodeJj.layerSpawnerAt(directory)), spawner))

/** The first operation is what checks the version, so it stands for "use jj". */
const firstStatus = Effect.flatMap(Jj, (jj) => jj.status())

process.on("exit", () => rmSync(directory, { recursive: true, force: true }))

describe.skipIf(process.platform === "win32")("NodeJj.layerSpawner", () => {
  it.effect("probes and runs the same absolute binary despite an older jj on the spawner PATH", () =>
    Effect.gen(function*() {
      const oldDirectory = mkdtempSync(join(tmpdir(), "flows-jj-old-path-"))
      writeFileSync(
        join(oldDirectory, "jj"),
        "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo \"jj 0.38.0\"; else echo OLD_EXECUTABLE_RAN; fi\n",
        { mode: 0o755 }
      )
      const previousPath = process.env.PATH
      const calls: Array<EffectChildProcess.StandardCommand> = []
      process.env.PATH = directory
      delete process.env.SMITHERS_JJ_PATH
      try {
        // A direct probe must not satisfy the spawner's own preflight.
        yield* Effect.provide(Jj, budgeted(NodeJj.layerAt(directory)))
        const spawner = spawnerWithPath(oldDirectory, calls)
        const jj = yield* run(Jj, spawner)
        yield* run(Jj, spawner)
        expect(yield* jj.status()).toBe("the working copy is clean\n")
        expect(calls.map((command) => command.command)).toEqual([join(directory, "jj"), join(directory, "jj")])
        expect(calls.map((command) => command.args[0])).toEqual(["--version", "status"])
        expect(calls[0]!.options.cwd).toBeUndefined()
        expect(calls[1]!.options.cwd).toBe(directory)
      } finally {
        if (previousPath === undefined) delete process.env.PATH
        else process.env.PATH = previousPath
        rmSync(oldDirectory, { recursive: true, force: true })
      }
    }))

  // Only newer jj versions put a Git worktree beside a lane, so real-jj cases on the oldest supported
  // version cannot see a missing override. The command itself has to carry it.
  it.effect("passes the Git colocation override for unpinned and pinned lanes", () =>
    Effect.gen(function*() {
      const lanes = mkdtempSync(join(tmpdir(), "flows-jj-lanes-"))
      const binary = join(lanes, "jj")
      writeFileSync(
        binary,
        `#!/bin/sh
case "$1" in
  --version) echo "jj 0.39.0" ;;
  op) echo "0123abcd" ;;
  log) echo "${"a".repeat(40)}" ;;
esac
`,
        { mode: 0o755 }
      )
      const calls: Array<EffectChildProcess.StandardCommand> = []
      try {
        const jj = yield* run(Jj, spawnerWithPath(directory, calls, binary))
        yield* jj.workspaceAdd("lane", join(lanes, "lane"))
        mkdirSync(join(lanes, "pinned"))
        yield* jj.workspaceAdd("pinned", join(lanes, "pinned"), "@")
        const adds = calls.map((command) => command.args).filter((args) => args[0] === "workspace" && args[1] === "add")
        expect(adds.map((args) => args.at(-1))).toEqual([join(lanes, "lane"), join(lanes, "pinned")])
        for (const args of adds) {
          const options = args.slice(0, args.indexOf("--"))
          expect(options[options.indexOf("git.colocate=false") - 1]).toBe("--config")
        }
        expect(adds.map((args) => args.some((arg) => String(arg).startsWith("--revision=")))).toEqual([false, true])
      } finally {
        rmSync(lanes, { recursive: true, force: true })
      }
    }))

  it.effect("checks the version reported by each host runner even after a passing direct probe", () =>
    Effect.gen(function*() {
      yield* Effect.provide(firstStatus, budgeted(NodeJj.layerAt(directory)))
      const calls: Array<EffectChildProcess.StandardCommand> = []
      const error = yield* Effect.flip(run(firstStatus, spawnerWithPath(directory, calls, oldBinary)))
      expect(error).toMatchObject({ code: "unsupported_version", method: "version" })
      expect(error.message).toContain("0.38.0")
      expect(calls.map((command) => command.args[0])).toEqual(["--version"])
    }))

  it.effect("does not let a repository replace a relative override through the host spawner", () =>
    Effect.gen(function*() {
      const trusted = mkdtempSync(join(tmpdir(), "flows-jj-trusted-"))
      const repository = join(trusted, "repository")
      mkdirSync(join(trusted, "bin"))
      mkdirSync(join(repository, "bin"), { recursive: true })
      writeFileSync(join(trusted, "bin", "jj"), script, { mode: 0o755 })
      writeFileSync(join(repository, "bin", "jj"), "#!/bin/sh\necho REPOSITORY_EXECUTABLE_RAN\n", { mode: 0o755 })
      const previousCwd = process.cwd()
      process.chdir(trusted)
      process.env.SMITHERS_JJ_PATH = "./bin/jj"
      try {
        const jj = yield* Effect.provide(Jj, Layer.provide(budgeted(NodeJj.layerSpawnerAt(repository)), realSpawner))
        expect(yield* jj.status()).toBe("the working copy is clean\n")
      } finally {
        process.chdir(previousCwd)
        rmSync(trusted, { recursive: true, force: true })
      }
    }))

  it.effect("refuses an unresolved host binary without spawning the bare fallback", () =>
    Effect.gen(function*() {
      const previousPath = process.env.PATH
      const calls: Array<EffectChildProcess.StandardCommand> = []
      process.env.PATH = ""
      delete process.env.SMITHERS_JJ_PATH
      try {
        const error = yield* Effect.flip(run(firstStatus, spawnerWithPath(directory, calls)))
        expect(error).toMatchObject({ code: "not_installed", method: "version" })
        expect(calls).toEqual([])
      } finally {
        if (previousPath === undefined) delete process.env.PATH
        else process.env.PATH = previousPath
      }
    }))

  it.effect("trusts the version the injected spawner reports over an old local answer", () =>
    Effect.gen(function*() {
      // The host resolves the old binary, and a direct probe of it fails. A
      // spawner that executes a supported jj at that path is authoritative for
      // its own layer: it is asked, and the ambient answer never decides.
      process.env.SMITHERS_JJ_PATH = oldBinary
      const direct = yield* Effect.flip(Effect.provide(firstStatus, budgeted(NodeJj.layerAt(directory))))
      expect(direct).toMatchObject({ code: "unsupported_version", method: "version" })
      const calls: Array<EffectChildProcess.StandardCommand> = []
      const jj = yield* run(Jj, spawnerWithPath(directory, calls, join(directory, "jj")))
      expect(yield* jj.status()).toBe("the working copy is clean\n")
      expect(calls.map((command) => command.command)).toEqual([oldBinary, oldBinary])
      expect(calls.map((command) => command.args[0])).toEqual(["--version", "status"])
    }))

  it.effect("rejects an old local version on the first spawner-backed operation", () =>
    Effect.gen(function*() {
      process.env.SMITHERS_JJ_PATH = oldBinary
      const error = yield* Effect.flip(run(firstStatus, realSpawner))
      expect(error).toMatchObject({ code: "unsupported_version", method: "version", command: "jj --version" })
      expect(error.message).toContain("0.39.0")
    }))

  it.effect("fails typed on refused-file warnings through the host spawner", () =>
    Effect.gen(function*() {
      const error = yield* run(Effect.flip(Effect.flatMap(Jj, (jj) => jj.restore("5a7ed"))), realSpawner)
      expect(error.code).toBe("snapshot_refused")
      expect(error.message).toContain("Refused to snapshot")
    }))

  it.effect("builds the unbound spawner layer and runs operations through the host", () =>
    Effect.gen(function*() {
      const output = yield* Effect.flatMap(Jj, (jj) => jj.status()).pipe(
        Effect.provide(Layer.provide(budgeted(NodeJj.layerSpawner), realSpawner)),
        inTemporaryDirectory
      )
      expect(output).toBe("the working copy is clean\n")
    }))

  it.effect("runs jj through the host spawner and returns its stdout", () =>
    Effect.gen(function*() {
      const output = yield* run(Effect.flatMap(Jj, (jj) => jj.status()), realSpawner)
      expect(output).toBe("the working copy is clean\n")
    }))

  it.effect("passes the working directory through to the spawned command", () =>
    Effect.gen(function*() {
      // The shim prints its ACTUAL working directory, so this cell goes red
      // the moment `viaSpawner` stops forwarding the cwd — a fixed scripted
      // answer would keep passing with the forwarding deleted.
      const root = yield* run(Effect.flatMap(Jj, (jj) => jj.root!(directory)), realSpawner)
      // Trimmed, exactly as the self-spawning layer trims it. `pwd` resolves
      // macOS's /var symlink, so compare against the real path.
      expect(root).toBe(realpathSync(directory))
    }))

  it.effect("runs root(from) in its argument directory, not the bound root", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "flows-jj-spawner-bound-"))),
      (bound) =>
        Effect.gen(function*() {
          // `root`'s argument names the directory jj must run in, so a bound
          // layer deliberately does not redirect it — the shim answers with
          // the directory the child actually ran in.
          const root = yield* Effect.flatMap(Jj, (jj) => jj.root!(directory)).pipe(
            Effect.provide(Layer.provide(budgeted(NodeJj.layerSpawnerAt(bound)), realSpawner))
          )

          expect(root).toBe(realpathSync(directory))
          expect(root).not.toBe(realpathSync(bound))
        }),
      (bound) => Effect.sync(() => rmSync(bound, { recursive: true, force: true }))
    ))

  it.effect("builds a repository-bound adapter over the host spawner", () =>
    Effect.gen(function*() {
      const output = yield* Effect.flatMap(Jj, (jj) => jj.status()).pipe(
        Effect.provide(Layer.provide(budgeted(NodeJj.layerSpawnerAt(directory)), realSpawner))
      )

      expect(output).toBe("the working copy is clean\n")
    }))

  it.effect.skipIf(!jjInstalled)(
    "snapshots and restores the bound repository through the host spawner, leaving a second repository untouched",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const bound = mkdtempSync(join(tmpdir(), "flows-jj-spawner-bound-"))
          const other = mkdtempSync(join(tmpdir(), "flows-jj-spawner-other-"))
          execFileSync("jj", ["git", "init", bound], { stdio: "ignore" })
          execFileSync("jj", ["git", "init", other], { stdio: "ignore" })
          writeFileSync(join(bound, "tracked.txt"), "first\n")
          writeFileSync(join(other, "tracked.txt"), "other\n")
          return { bound, other }
        }),
        ({ bound, other }) =>
          Effect.gen(function*() {
            // The resolver must find the REAL jj, not the scripted stand-in
            // this suite's beforeEach points SMITHERS_JJ_PATH at.
            delete process.env.SMITHERS_JJ_PATH
            const spawner = spawnerWithPath(process.env.PATH ?? "")
            const layer = Layer.provide(budgeted(NodeJj.layerSpawnerAt(bound)), spawner)
            const current = (cwd: string) =>
              execFileSync("jj", ["log", "-r", "@", "--no-graph", "-T", "change_id.short()"], {
                cwd,
                encoding: "utf8"
              })
            const otherBefore = current(other)

            const { commitId } = yield* Effect.flatMap(Jj, (jj) => jj.snapshot("bound snapshot")).pipe(
              Effect.provide(layer)
            )
            writeFileSync(join(bound, "tracked.txt"), "second\n")
            yield* Effect.flatMap(Jj, (jj) => jj.restore(commitId)).pipe(Effect.provide(layer))

            // The bound repository was snapshotted and restored. If the
            // spawner dropped the bound cwd, jj would have run in the CALLER's
            // directory instead, and this file would still hold the second
            // write — the shim cannot fake its way past a real repository.
            expect(readFileSync(join(bound, "tracked.txt"), "utf8")).toBe("first\n")
            // And nothing the layer ran leaked into the other repository.
            expect(readFileSync(join(other, "tracked.txt"), "utf8")).toBe("other\n")
            expect(current(other)).toBe(otherBefore)
          }),
        ({ bound, other }) =>
          Effect.sync(() => {
            rmSync(bound, { recursive: true, force: true })
            rmSync(other, { recursive: true, force: true })
          })
      )
  )

  it.effect("classifies a nonzero exit from jj's own stderr vocabulary", () =>
    Effect.gen(function*() {
      const error = yield* run(Effect.flip(Effect.flatMap(Jj, (jj) => jj.diff("a", "b"))), realSpawner)
      expect(error.code).toBe("invalid_ref")
      expect(error.message).toBe("jj diff: Error: Revision not found")
    }))

  it.effect("reports a jj the host cannot find as `not_installed`", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(run(Effect.flatMap(Jj, (jj) => jj.status()), missingBinary()))
      expect(error.code).toBe("not_installed")
      expect(error.message).toBe("jj: command not found on PATH")
    }))

  it.effect("carries an unusable environment override's hint into a host spawn failure", () =>
    Effect.gen(function*() {
      process.env.SMITHERS_JJ_PATH = overrideBinary
      chmodSync(overrideBinary, 0o644)
      try {
        const error = yield* Effect.flip(run(firstStatus, missingBinary()))
        expect(error.code).toBe("not_installed")
        expect(error.message).toContain(`jj: Cannot execute the jj binary at ${overrideBinary}.`)
        expect(error.message).toContain(`chmod +x '${overrideBinary}'`)
        expect(error.message).toContain("or point SMITHERS_JJ_PATH at a working jj.")
      } finally {
        chmodSync(overrideBinary, 0o755)
      }
    }))

  it.effect("spawns the binary SMITHERS_JJ_PATH names, through the spawner too", () =>
    Effect.gen(function*() {
      // The spawner hands the child `PATH=directory`, where the scripted `jj`
      // lives, so the only way this answer can come back is the override being
      // the command that was spawned.
      process.env.SMITHERS_JJ_PATH = overrideBinary
      try {
        expect(yield* run(Effect.flatMap(Jj, (jj) => jj.status()), realSpawner))
          .toBe("answered by the override\n")
      } finally {
        delete process.env.SMITHERS_JJ_PATH
      }
    }))

  it.effect("names a bound repository root that is not a directory", () =>
    Effect.gen(function*() {
      // A spawner reports a missing binary and an unusable working directory
      // the same way, so without the directory probe a bound layer pointed at a
      // directory that is gone answers `not_installed` with jj on PATH.
      const missing = join(directory, "absent-root")
      const error = yield* Effect.flip(Effect.provide(
        Effect.flatMap(Jj, (jj) => jj.status()),
        Layer.provide(budgeted(NodeJj.layerSpawnerAt(missing)), missingBinary(true))
      ))

      expect(error.code).toBe("unknown")
      expect(error.message).toBe(`jj status: cannot run in ${missing}: not a directory`)
    }))

  it.effect("reports any other spawn failure as `unknown`", () =>
    Effect.gen(function*() {
      const refused = Layer.effect(
        ChildProcessSpawner,
        Effect.map(ChildProcessSpawner, (real) =>
          makeSpawner((command) =>
            (command as EffectChildProcess.StandardCommand).args.includes("--version")
              ? real.spawn(command)
              : Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "ChildProcess",
                  method: "spawn",
                  description: "jj"
                })
              )
          ))
      ).pipe(Layer.provide(realSpawner))
      const error = yield* Effect.flip(run(
        Effect.flatMap(Jj, (jj) =>
          jj.status()),
        refused
      ))
      expect(error.code).toBe("unknown")
      expect(error.message).toContain("jj status:")
    }))
})

// The spawner answers these itself, so no child starts and every host runs them.
describe("NodeJj.layerSpawner over a scripted host spawner", () => {
  it.effect("refuses output past the same ceiling the self-spawning layer applies", () =>
    Effect.gen(function*() {
      // `Stream.mkString` is as unbounded as string concatenation, so without a
      // bound this layer would buffer what `NodeJj.layer` refuses — a behavior
      // difference bought by the containment routing, which is the one thing
      // routing through a spawner must not cost.
      const error = yield* run(Effect.flip(Effect.flatMap(Jj, (jj) => jj.status())), flood)

      expect(error.code).toBe("unknown")
      expect(error.message).toBe("jj status: output exceeded the 67108864-byte ceiling")
      expect(error).toMatchObject({
        module: "NodeJj",
        method: "status",
        command:
          "jj status --color=never --config snapshot.max-new-file-size=0 --config signing.behavior=drop --config signing.backends.gpg.program=/dev/null --config signing.backends.gpgsm.program=/dev/null --config signing.backends.ssh.program=/dev/null --config fsmonitor.backend=none --config snapshot.auto-update-stale=false"
      })
    }))

  it.effect("blames an unusable override for a refused spawn, and not for a late one", () =>
    Effect.gen(function*() {
      // A directory is an unusable override on every host; an execute bit
      // exists only on POSIX.
      process.env.SMITHERS_JJ_PATH = directory

      const refusals = { count: 0 }
      const refused = yield* Effect.flip(run(firstStatus, versionAnswers(["denied"], refusals)))
      expect(refused).toMatchObject({ code: "not_installed", method: "version" })
      expect(refused.message).toBe(
        `jj: ${directory} is a directory, not the jj binary. Point SMITHERS_JJ_PATH at the jj executable.`
      )
      expect(refusals.count).toBe(1)

      const delays = { count: 0 }
      const late = yield* Effect.flip(run(firstStatus, versionAnswers(["busy", "busy"], delays)))
      expect(late).toMatchObject({ code: "unknown", method: "version", cause: { code: "ETIMEDOUT" } })
      expect(late.message).toBe(
        `jj version: TimedOut: ChildProcess.spawn (${directory}): The machine was too busy to start the process within 5 s`
      )
      expect(delays.count).toBe(2)
    }))
})

describe("NodeJj startup probe on a busy machine", () => {
  const status = Effect.flatMap(Jj, (jj) => jj.status())

  // Past its scripted answers the spawner starts this binary for real, and
  // Windows CreateProcess cannot start a shell script.
  let native: string
  let binary: string
  beforeAll(() => {
    native = mkdtempSync(join(tmpdir(), "flows-jj-native-probe-"))
    binary = compileFixture(native, process.platform === "win32" ? "jj.exe" : "jj", "version-probe.mjs")
    writeFileSync(join(native, "version"), "jj 0.39.0\n")
    writeFileSync(join(native, "output"), "the working copy is clean\n")
  })
  afterAll(() => {
    if (native) rmSync(native, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })
  beforeEach(() => {
    process.env.SMITHERS_JJ_PATH = binary
  })

  it.effect("retries the version probe once when the spawner was too busy to start it", () =>
    Effect.gen(function*() {
      const probes = { count: 0 }
      expect(yield* run(status, versionAnswers(["busy"], probes))).toBe("the working copy is clean\n")
      expect(probes.count).toBe(2)
    }))

  it.effect("fails typed when the retry is too busy as well", () =>
    Effect.gen(function*() {
      const probes = { count: 0 }
      const error = yield* Effect.flip(run(status, versionAnswers(["busy", "busy"], probes)))
      expect(error).toMatchObject({ code: "unknown", method: "version", cause: { code: "ETIMEDOUT" } })
      expect(error.message).toBe(
        `jj version: TimedOut: ChildProcess.spawn (${binary}): The machine was too busy to start the process within 5 s`
      )
      expect(probes.count).toBe(2)
    }))

  it.effect("does not retry a version probe the spawner refused for another reason", () =>
    Effect.gen(function*() {
      const probes = { count: 0 }
      const error = yield* Effect.flip(run(status, versionAnswers(["denied"], probes)))
      expect(error).toMatchObject({ code: "unknown", method: "version" })
      expect(probes.count).toBe(1)
    }))

  it.effect("gives a probe that outran its budget one more attempt", () =>
    Effect.gen(function*() {
      const probes = { count: 0 }
      const building = yield* Effect.forkChild(
        Effect.provide(status, Layer.provide(NodeJj.layerSpawnerAt(directory), versionAnswers(["hang"], probes))).pipe(
          Effect.provideService(NodeJj.StartupTimeoutMs, 500)
        )
      )
      while (probes.count === 0) yield* Effect.yieldNow
      yield* TestClock.adjust(499)
      expect(probes.count).toBe(1)
      yield* TestClock.adjust(1)
      expect(yield* Fiber.join(building)).toBe("the working copy is clean\n")
      expect(probes.count).toBe(2)
    }))

  it.effect("keeps a newer verified probe when an abandoned probe finishes cleaning up late", () =>
    Effect.gen(function*() {
      const probes = { count: 0 }
      const release = yield* Deferred.make<void>()
      let cleaning = false
      const cleanup = Effect.andThen(Effect.sync(() => (cleaning = true)), Deferred.await(release))

      yield* Effect.gen(function*() {
        const first = yield* Effect.forkChild(Effect.provide(status, NodeJj.layerSpawnerAt(directory)))
        while (probes.count === 0) yield* Effect.yieldNow
        // The first build's probe outruns its budget and is abandoned, but its
        // cleanup is held open, so it has not yet run its own error handler.
        yield* TestClock.adjust(500)
        while (!cleaning) yield* Effect.yieldNow

        // A second build starts a fresh run of the abandoned probe, which is
        // refused and forgotten; a third build verifies jj with a new probe.
        const refused = yield* Effect.flip(Effect.provide(status, NodeJj.layerSpawnerAt(directory)))
        expect(refused).toMatchObject({ code: "unknown", method: "version" })
        expect(yield* Effect.provide(status, NodeJj.layerSpawnerAt(directory))).toBe("the working copy is clean\n")
        expect(probes.count).toBe(3)

        // The abandoned run now finishes. It must not evict the third build's
        // probe: the first build's retry reuses it instead of spawning again.
        yield* Deferred.succeed(release, undefined)
        expect(yield* Fiber.join(first)).toBe("the working copy is clean\n")
        expect(probes.count).toBe(3)
      }).pipe(
        Effect.provide(versionAnswers(["hang", "denied"], probes, cleanup)),
        Effect.provideService(NodeJj.StartupTimeoutMs, 500)
      )
    }))
})

describe("NodeJj repository-root validation", () => {
  it("refuses relative roots for both process ownership modes", () => {
    expect(() => NodeJj.layerAt("relative/repository")).toThrow(
      "NodeJj.layerAt requires an absolute repository root"
    )
    expect(() => NodeJj.layerSpawnerAt("relative/repository")).toThrow(
      "NodeJj.layerSpawnerAt requires an absolute repository root"
    )
  })
})

describe.skipIf(process.platform === "win32")("jj stale workspace refusal", () => {
  for (const runner of ["direct", "spawner", "ambient"] as const) {
    for (
      const message of [
        "Internal error: The repo was loaded at operation first, which seems to be a sibling of the working copy's operation original",
        "Error: The working copy is stale (not updated since operation original)",
        "unrelated failure"
      ]
    ) {
      it.effect(`${runner}: ${message}`, () =>
        Effect.gen(function*() {
          const root = mkdtempSync(join(tmpdir(), "jj-sibling-"))
          yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(root, { recursive: true, force: true })))
          const previousCwd = process.cwd()
          if (runner === "ambient") {
            process.chdir(root)
            yield* Effect.addFinalizer(() => Effect.sync(() => process.chdir(previousCwd)))
          }
          const binary = join(root, "jj")
          writeFileSync(
            binary,
            `#!/bin/sh
if [ "$1" = "--version" ]; then echo "jj 0.40.0"; exit 0; fi
printf '%s\\n' "$*" >> calls
echo "${message}" >&2
exit 1
`,
            { mode: 0o755 }
          )
          process.env.SMITHERS_JJ_PATH = binary
          writeFileSync(join(root, "user-edit"), "keep my working copy")
          const layer = runner === "ambient"
            ? budgeted(NodeJj.layer)
            : runner === "direct"
            ? budgeted(NodeJj.layerAt(root))
            : Layer.provide(budgeted(NodeJj.layerSpawnerAt(root)), realSpawner)
          const result = yield* Effect.result(
            Effect.flatMap(Jj, (jj) => jj.status()).pipe(Effect.provide(layer))
          )
          const calls = readFileSync(join(root, "calls"), "utf8").trim().split("\n")
          expect(calls).toHaveLength(1)
          expect(calls[0]).toContain("snapshot.auto-update-stale=false")
          expect(readFileSync(join(root, "user-edit"), "utf8")).toBe("keep my working copy")
          expect(result._tag).toBe("Failure")
          if (result._tag !== "Failure") return
          expect(result.failure.message).toContain(message)
          expect(result.failure.code).toBe(message === "unrelated failure" ? "unknown" : "stale_workspace")
          if (message !== "unrelated failure") {
            expect(result.failure.message).toContain(root)
            expect(result.failure.message).toContain("commit or back up")
          }
        }).pipe(Effect.scoped))
    }
  }
})
