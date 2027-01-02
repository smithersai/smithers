/**
 * `NodeJj`'s error surface, driven against a stand-in `jj` on `PATH`.
 *
 * A real repository cannot produce every failure vocabulary on demand — jj
 * reports conflicts, missing revisions, and signal deaths under conditions a
 * test cannot reliably stage. The classification is the contract, so the binary
 * is scripted instead and the service is exercised end to end through it.
 */
// Every case here runs on real elapsed time — subprocess spawns, file locks,
// mtimes, and poll loops — so the suite uses `it.live`; `it.effect`'s
// TestClock never advances for them.

import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Schedule from "effect/Schedule"
import type { ChildProcess } from "node:child_process"
import { subscribe, unsubscribe } from "node:diagnostics_channel"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isJjError, Jj, type JjError } from "../src/Jj.ts"
import * as NodeJj from "../src/node/NodeJj.ts"
import { budgeted } from "./budgeted.ts"
import { compileFixture } from "./compileFixture.ts"
import { inTemporaryDirectory } from "./inTemporaryDirectory.ts"

const executable = process.platform === "win32" ? "jj.exe" : "jj"

// These checks rely on POSIX signals, pipes and utilities.
const script = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "jj 0.39.0"; exit 0; fi
case "$FLOWS_FAKE_JJ" in
  long-stdout) i=0; while [ $i -lt 4000 ]; do echo "SECRET_FILE_CONTENT_LINE_$i"; i=$((i+1)); done; kill -9 $$ ;;
  utf8-split) printf 'caf\\303'; /bin/sleep 0.2; printf '\\251 au lait\\n'; exit 0 ;;
  latin1) /usr/bin/head -c 23068672 /dev/zero | LC_ALL=C /usr/bin/tr '\\000' '\\351' ;;
  signal) kill -9 $$ ;;
  slow) echo $$ > "$FLOWS_FAKE_JJ_MARKER.pid"; : > "$FLOWS_FAKE_JJ_MARKER.started"; /bin/sleep 1; : > "$FLOWS_FAKE_JJ_MARKER" ;;
  orphan) echo $$ > "$FLOWS_FAKE_JJ_MARKER.pid"
    (: > "$FLOWS_FAKE_JJ_MARKER.started"; /bin/sleep 1; : > "$FLOWS_FAKE_JJ_MARKER") & exit 0 ;;
  *) exit 0 ;;
esac
`

/**
 * Poll for a marker file rather than sleeping a fixed span: a fixed wait is
 * sized against an unloaded machine and turns spawn latency into a red suite
 * (issue #170).
 */
const waitFor = (path: string) =>
  Effect.retry(
    Effect.suspend(() => existsSync(path) ? Effect.void : Effect.fail("absent" as const)),
    { times: 300, schedule: Schedule.spaced(10) }
  )

/**
 * Poll until `pid` is no longer a live process.
 *
 * Process liveness is the positive signal that Node has reaped the direct child
 * and populated its exit state. It works for both an interrupted process and a
 * process whose descendant keeps the pipes open after the direct child exits.
 */
const waitForExit = (pid: number) =>
  Effect.retry(
    Effect.suspend(() => {
      try {
        process.kill(pid, 0)
        return Effect.fail("alive" as const)
      } catch {
        return Effect.void
      }
    }),
    { times: 500, schedule: Schedule.spaced(10) }
  )

/**
 * Runs `operation` and observes only the test binary once Node starts it.
 *
 * Node publishes the real handle on this channel, so a case can act on the
 * child the layer started, at the event that matters, without replacing the
 * spawn. A PID is not enough on Windows, where a process can be gone before
 * Node has recorded its exit.
 */
const observingChild = <A, E, R>(operation: Effect.Effect<A, E, R>, observe: (child: ChildProcess) => void) => {
  const onChild = (message: unknown): void => {
    const child = (message as { readonly process: ChildProcess }).process
    // The channel is process-wide. Node sets spawnfile after publishing the handle.
    child.once("spawn", () => {
      if (child.spawnfile === join(directory, executable) && child.spawnargs[1] === "status") observe(child)
    })
  }
  return Effect.acquireUseRelease(
    Effect.sync(() => subscribe("child_process", onChild)),
    () => operation,
    () =>
      Effect.sync(() => {
        unsubscribe("child_process", onChild)
      })
  )
}

let directory: string

const run = <A, E>(effect: Effect.Effect<A, E, Jj>) => Effect.provide(effect, budgeted(NodeJj.layerAt(directory)))

/** `Jj`'s channel names the kernel's failures too; an undecorated layer produces only jj's own. */
const asJjError = (error: unknown): JjError => {
  if (!isJjError(error)) throw new Error(`expected a JjError from an undecorated host layer, got ${String(error)}`)
  return error
}

const status = (mode: string) => {
  process.env.FLOWS_FAKE_JJ = mode
  return run(Effect.flip(Effect.flatMap(Jj, (jj) => jj.status())))
}

const fixtureOnPath = (install: (root: string) => void | Promise<void>) => {
  const previous = new Map<string, string | undefined>()

  beforeAll(async () => {
    for (const key of ["PATH", "SMITHERS_JJ_PATH", "FLOWS_JJ_PATH", "FLOWS_FAKE_JJ", "FLOWS_FAKE_JJ_MARKER"]) {
      previous.set(key, process.env[key])
    }
    directory = await mkdtemp(join(tmpdir(), "flows-fake-jj-"))
    await install(directory)
    process.env.PATH = directory
    // The adapter honours SMITHERS_JJ_PATH, so a developer who has one set
    // would otherwise run their own jj instead of the scripted fake.
    delete process.env.SMITHERS_JJ_PATH
    delete process.env.FLOWS_JJ_PATH
  })

  afterAll(async () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })
}

describe("NodeJj failure classification", () => {
  fixtureOnPath((root) => {
    compileFixture(root, executable, "classification-probe.ts")
  })

  it.live("fails typed when a successful command warns that files were refused", () =>
    Effect.gen(function*() {
      const error = yield* status("refused")
      expect(error.code).toBe("snapshot_refused")
      expect(error.message).toContain("artifact.bin")
      expect(asJjError(error).command).toBe(
        "jj status --color=never --config snapshot.max-new-file-size=0 --config signing.behavior=drop --config signing.backends.gpg.program=/dev/null --config signing.backends.gpgsm.program=/dev/null --config signing.backends.ssh.program=/dev/null --config fsmonitor.backend=none --config snapshot.auto-update-stale=false"
      )
    }))

  it.live("classifies conflict vocabulary as `conflict`", () =>
    Effect.gen(function*() {
      const error = yield* status("conflict")

      expect(error.code).toBe("conflict")
      expect(error.message).toBe("jj status: Error: would leave conflicts in note.txt")
    }))

  it.live("classifies `revision not found` as `invalid_ref`", () =>
    Effect.gen(function*() {
      expect((yield* status("revision-not-found")).code).toBe("invalid_ref")
    }))

  it.live("classifies a REVISION that doesn't exist as `invalid_ref`, ahead of the conflict vocabulary", () =>
    Effect.gen(function*() {
      // `Error: Revision "conflict-fix" doesn't exist` is the case a bare
      // `includes("conflict")`, tested first, read as a conflicted repository.
      // `invalid_ref` is the durable code a journal has to carry for it.
      const error = yield* status("revision-doesnt-exist")

      expect(error.code).toBe("invalid_ref")
      expect(error.message).toContain("conflict-fix")
    }))

  it.live("does not read a PATH diagnostic as a missing revision", () =>
    Effect.gen(function*() {
      // `Jj.ts` defines `invalid_ref` as "the change id or revision does not
      // resolve". A missing path is not one, so it stays `unknown`.
      expect((yield* status("path-doesnt-exist")).code).toBe("unknown")
    }))

  it.live("does not read a path that merely contains the word conflict as a conflict", () =>
    Effect.gen(function*() {
      expect((yield* status("conflict-named-path")).code).toBe("unknown")
    }))

  it.live("reads the conflict half of an error chain, not only its first line", () =>
    Effect.gen(function*() {
      // jj prints `Error: <top>` then `Caused by: <inner>`, and the conflict
      // wording is usually the inner line, so anchoring only on `Error:` would
      // journal a real conflict as `unknown`.
      expect((yield* status("chained-conflict")).code).toBe("conflict")
    }))

  it.live("classifies `failed to parse revset` as `invalid_ref`, agreeing with the wasm layer", () =>
    Effect.gen(function*() {
      expect((yield* status("revset-parse")).code).toBe("invalid_ref")
    }))

  it.live("classifies an `exactly(…, 1)` revset that misses or widens as `invalid_ref`", () =>
    Effect.gen(function*() {
      // Every id the adapter hands to jj is wrapped as `exactly(commit_id(x), 1)`
      // or `exactly(change_id(x), 1)`, so a journal pointer that no longer
      // resolves is reported in these sentences and in no other. An ambiguous
      // prefix is the wasm layer's `invalid_ref` too.
      expect((yield* status("revset-fewer")).code).toBe("invalid_ref")
      expect((yield* status("revset-more")).code).toBe("invalid_ref")
    }))

  it.live("classifies empty revisions as `invalid_ref` before any spawn", () =>
    Effect.gen(function*() {
      process.env.FLOWS_FAKE_JJ = "ok" // the fake would exit 0: proof no spawn happened
      const restoreError = yield* run(Effect.flip(Effect.flatMap(Jj, (jj) => jj.restore(""))))
      expect(restoreError.code).toBe("invalid_ref")
      expect(restoreError.message).toBe("jj restore: empty revision string")
      // Refusing before the spawn is not a reason to drop the metadata: the
      // command is the one the operation would have run, so every failure this
      // adapter produces can be attributed the same way.
      expect(restoreError).toMatchObject({ module: "NodeJj", method: "restore", command: "jj restore" })
      const diffError = yield* run(Effect.flip(Effect.flatMap(Jj, (jj) => jj.diff("@", ""))))
      expect(diffError.code).toBe("invalid_ref")
      expect(diffError.message).toBe("jj diff: empty revision string")
      expect(asJjError(diffError).command).toBe("jj diff")
      const addError = yield* run(
        Effect.flip(Effect.flatMap(Jj, (jj) => jj.workspaceAdd("lane", "/tmp/lane", "")))
      )
      expect(addError).toMatchObject({ method: "workspaceAdd", command: "jj workspace add" })
      const revertError = yield* run(Effect.flip(Effect.flatMap(Jj, (jj) => jj.revert!(""))))
      expect(revertError).toMatchObject({ method: "revert", command: "jj revert" })
    }))

  // Template aliases can rewrite what `op log -T id` prints (R1-Fable-D1-041).

  it.live("refuses an operation id that is not hex before pinning a read to it", () =>
    Effect.gen(function*() {
      process.env.FLOWS_FAKE_JJ = "op-alias"
      process.env.FLOWS_FAKE_JJ_MARKER = join(directory, "op-alias-pinned")
      for (
        const [method, operation] of [
          ["diff", Effect.flatMap(Jj, (jj) => jj.diff("@-", "@"))],
          ["snapshot", Effect.flatMap(Jj, (jj) => jj.snapshot("aliased"))],
          ["workspaceAdd", Effect.flatMap(Jj, (jj) => jj.workspaceAdd("lane", join(directory, "op-lane"), "@"))]
        ] as const
      ) {
        const error = yield* run(Effect.flip<unknown, Effect.Error<typeof operation>, Jj>(operation))
        expect(error).toMatchObject({ code: "unknown", method, command: "jj op log" })
        expect(error.message).toBe(`jj ${method}: "@" is not an operation id`)
      }
      // No read ran pinned to the refused value.
      expect(existsSync(process.env.FLOWS_FAKE_JJ_MARKER)).toBe(false)
    }))

  it.live("falls back to stdout for the message when stderr is empty", () =>
    Effect.gen(function*() {
      const error = yield* status("stdout-only")

      expect(error.code).toBe("unknown")
      expect(error.message).toBe("jj status: Error: reported on stdout")
    }))

  it.live("classifies the whole of a long stderr and quotes only its head", () =>
    Effect.gen(function*() {
      // The diagnosis sits under thousands of warning lines. The code comes from
      // all of the text; the message carries the same bounded excerpt.
      const error = yield* status("long-stderr")

      expect(error.code).toBe("invalid_ref")
      expect(error.message.startsWith("jj status: Warning: line 0 of a long warning\n")).toBe(true)
      expect(error.message).not.toContain("Revision not found")
      expect(error.message.endsWith("…")).toBe(true)
      expect(error.message.length).toBe("jj status: ".length + 4096)
    }))

  it.live("names the exit code of a `jj` that failed with nothing to report", () =>
    Effect.gen(function*() {
      // The other empty-stream failure: no signal, no stderr, just a code.
      // Without the fallback this journaled the same empty `jj status: ` a
      // signal death did, and the two could not be told apart.
      const error = yield* status("silent-exit")

      expect(error.code).toBe("unknown")
      expect(error.message).toBe("jj status: exited with code 3")
    }))

  it.live("succeeds and returns stdout when the command exits zero", () =>
    Effect.gen(function*() {
      process.env.FLOWS_FAKE_JJ = "ok"

      expect(yield* run(Effect.flatMap(Jj, (jj) => jj.status()))).toBe("")
    }))

  it.live("spawns the binary SMITHERS_JJ_PATH names rather than searching PATH", () =>
    Effect.gen(function*() {
      // `smithers doctor` prints the override as the jj this host runs, so it
      // has to be the file that actually runs: PATH holds no jj at all here.
      const path = process.env.PATH
      process.env.PATH = join(directory, "empty-bin")
      process.env.SMITHERS_JJ_PATH = join(directory, executable)
      process.env.FLOWS_FAKE_JJ = "stdout-only"
      try {
        const error = yield* status("stdout-only")

        expect(error.code).toBe("unknown")
        expect(error.message).toBe("jj status: Error: reported on stdout")
      } finally {
        process.env.PATH = path
        delete process.env.SMITHERS_JJ_PATH
      }
    }))

  it.live("names the working directory rather than blaming a missing jj", () =>
    Effect.gen(function*() {
      // `spawn(jj, { cwd })` reports a MISSING cwd as ENOENT, exactly as it
      // reports a missing binary, so a bound layer pointed at a directory that
      // is gone used to answer `not_installed` with jj sitting on PATH.
      const missing = join(directory, "gone")
      const error = yield* Effect.flip(
        Effect.provide(Effect.flatMap(Jj, (jj) => jj.status()), budgeted(NodeJj.layerAt(missing)))
      )

      expect(error.code).toBe("unknown")
      expect(error.message).toBe(`jj status: cannot run in ${missing}: not a directory`)
    }))

  it.live("bounds the command it records so a caller's message cannot ride into the journal", () =>
    Effect.gen(function*() {
      // `command` is journaled with the error and the argv holds whatever the
      // caller passed as a workspace name.
      process.env.FLOWS_FAKE_JJ = "conflict"
      const error = asJjError(
        yield* run(Effect.flip(Effect.flatMap(Jj, (jj) => jj.workspaceForget("m".repeat(2000)))))
      )

      expect(error.command!.length).toBeLessThan(600)
      expect(error.command!.endsWith("…")).toBe(true)
      expect(error.command!.startsWith("jj workspace forget")).toBe(true)
    }))

  it.live("names a starting path that is not there when asked for its root", () =>
    Effect.gen(function*() {
      // `root` resolves a FILE to its directory, and a path that is not there
      // at all is passed through so the spawn failure names it rather than
      // reporting a missing jj.
      const missing = join(directory, "no-such-tree")
      const error = asJjError(yield* run(Effect.flip(Effect.flatMap(Jj, (jj) => jj.root!(missing)))))

      expect(error.code).toBe("unknown")
      expect(error.message).toBe(`jj root: cannot run in ${missing}: not a directory`)
    }))

  it.live("keeps a synchronous spawn refusal in the typed channel", () =>
    Effect.gen(function*() {
      // `node:child_process` THROWS for an argument carrying a NUL byte rather
      // than emitting an `error` event, so an unguarded spawn turned a caller's
      // workspace name into a defect no `Jj` caller can catch.
      process.env.FLOWS_FAKE_JJ = "ok"
      const nul = String.fromCharCode(0)
      const error = yield* run(
        Effect.flip(Effect.flatMap(Jj, (jj) => jj.workspaceForget(`held${nul}name`)))
      )

      expect(error.code).toBe("unknown")
      expect(error.message).toContain("null bytes")
      expect(error).toMatchObject({ module: "NodeJj", method: "workspaceForget" })
    }))

  it.live("refuses to revert when jj's changed-path list is not JSON strings", () =>
    Effect.gen(function*() {
      const marker = join(directory, "reverted")
      process.env.FLOWS_FAKE_JJ_MARKER = marker

      for (
        const [mode, output, cause] of [
          ["revert-not-json", "docs/a.md\n", { name: "SyntaxError" }],
          ["revert-not-string", "42\n", { name: "TypeError", message: "path is not a string" }]
        ] as const
      ) {
        process.env.FLOWS_FAKE_JJ = mode
        const error = asJjError(yield* run(Effect.flip(Effect.flatMap(Jj, (jj) => jj.revert!("abc123")))))

        expect(error.code).toBe("unknown")
        expect(error.method).toBe("revert")
        expect(error.command).toBe("jj diff")
        expect(error.message).toBe(`jj revert: could not read changed paths: ${JSON.stringify(output)}`)
        expect(error.cause).toMatchObject(cause)
      }
      // A path list that does not parse stops the operation before `jj revert`.
      expect(existsSync(marker)).toBe(false)
    }))

  it.live("names the caller's directory when an unbound layer finds a stale workspace", () =>
    inTemporaryDirectory(Effect.gen(function*() {
      // An unbound layer hands jj no directory, so the advice has to name the
      // one the process is in: that is the workspace to recover.
      process.env.FLOWS_FAKE_JJ = "stale"
      const error = yield* Effect.flip(Effect.flatMap(Jj, (jj) => jj.status())).pipe(
        Effect.provide(budgeted(NodeJj.layer))
      )

      expect(error.code).toBe("stale_workspace")
      expect(error.message).toBe(
        "jj status: Error: The working copy is stale (not updated since operation original)\n"
          + `Workspace ${process.cwd()}: commit or back up your files and recover deliberately. `
          + "Smithers will not update the working copy automatically."
      )
    })))

  it.live("stops a child that never stops printing, instead of buffering it", () =>
    Effect.gen(function*() {
      // The engine outlives any one invocation, so an unbounded child is an
      // unbounded buffer in a long-lived process. The fake never exits on its
      // own: it is the ceiling that ends it.
      const marker = join(directory, "flood")
      process.env.FLOWS_FAKE_JJ_MARKER = marker

      const error = yield* status("flood")

      expect(error.code).toBe("unknown")
      expect(error.message).toBe("jj status: output exceeded the 67108864-byte ceiling")
      expect(error).toMatchObject({
        module: "NodeJj",
        method: "status",
        command:
          "jj status --color=never --config snapshot.max-new-file-size=0 --config signing.behavior=drop --config signing.backends.gpg.program=/dev/null --config signing.backends.gpgsm.program=/dev/null --config signing.backends.ssh.program=/dev/null --config fsmonitor.backend=none --config snapshot.auto-update-stale=false"
      })
      // Refusing the output is only half the answer: the child has to be gone,
      // not left filling a pipe nobody reads.
      yield* waitForExit(Number(readFileSync(`${marker}.pid`, "utf8").trim()))
    }))

  it.live("names the signal when a silent `jj` is killed through its process handle", () =>
    Effect.gen(function*() {
      // Windows has no signals of its own: Node names one only for a kill sent
      // through the handle that started the child, and a kill by PID reads as
      // exit code 1. The POSIX suite below covers a child that kills itself.
      process.env.FLOWS_FAKE_JJ = "ok"
      const jj = yield* run(Jj)
      // The first operation also runs the version probe; the next child is the operation's own.
      yield* jj.status()

      process.env.FLOWS_FAKE_JJ = "hold"
      const error = yield* Effect.flip(observingChild(jj.status(), (child) => {
        child.kill("SIGKILL")
      }))

      expect(error.code).toBe("unknown")
      expect(error.message).toBe("jj status: terminated by signal SIGKILL")
    }))

  it.live("ends a cancellation at jj's exit without waiting for its pipes to close", () =>
    Effect.gen(function*() {
      process.env.FLOWS_FAKE_JJ = "ok"
      const jj = yield* run(Jj)
      // The first operation also runs the version probe; the next child is the operation's own.
      yield* jj.status()

      const marker = join(directory, "hold-pipes")
      process.env.FLOWS_FAKE_JJ = "hold-pipes"
      process.env.FLOWS_FAKE_JJ_MARKER = marker
      writeFileSync(marker, "")
      const events: Array<string> = []
      let cancel = () => {}
      let reportClosed = () => {}
      const closed = new Promise<void>((resolve) => {
        reportClosed = resolve
      })
      // Node emits `exit` before `close`, so cancelling inside `exit` finds a
      // child that is already gone while its `close` is still to come. There is
      // no process left to signal or to wait for.
      yield* Effect.raceFirst(
        observingChild(jj.status(), (child) => {
          child.once("exit", () => cancel())
          child.once("close", () => {
            events.push("closed")
            reportClosed()
          })
        }).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              events.push(
                Exit.isSuccess(exit) ? "completed" : Cause.hasInterruptsOnly(exit.cause) ? "cancelled" : "failed"
              )
            })
          )
        ),
        Effect.callback<void>((resume) => {
          cancel = () => resume(Effect.void)
        })
      ).pipe(
        Effect.tap(() =>
          Effect.gen(function*() {
            yield* waitFor(`${marker}.pid`)
            const holder = Number(readFileSync(`${marker}.pid`, "utf8"))
            expect(holder).toBeGreaterThan(0)
            expect(process.kill(holder, 0)).toBe(true)
            expect(events[0]).toBe("cancelled")
          })
        ),
        Effect.ensuring(Effect.sync(() => rmSync(marker, { force: true })))
      )
      yield* Effect.promise(() => closed)
      expect(events).toEqual(["cancelled", "closed"])
    }))
})

describe.skipIf(process.platform === "win32")("NodeJj POSIX output and cancellation", () => {
  fixtureOnPath((root) => writeFile(join(root, "jj"), script, { mode: 0o755 }))

  it.live("quotes a bounded excerpt of a long stdout instead of journaling it whole", () =>
    Effect.gen(function*() {
      // A `diff` child killed after writing its stdout and before any stderr
      // used to put the whole stdout — file content — into the journaled
      // message, bounded only by the 64 MiB stream ceiling.
      const error = yield* status("long-stdout")

      expect(error.code).toBe("unknown")
      expect(error.message.startsWith("jj status: SECRET_FILE_CONTENT_LINE_0\n")).toBe(true)
      expect(error.message.endsWith("…")).toBe(true)
      expect(error.message.length).toBe("jj status: ".length + 4096)
    }))

  it.live("names the signal that killed a `jj` with nothing to report", () =>
    Effect.gen(function*() {
      // A silent child killed by the OS or an operator used to journal
      // `jj status: ` — an empty diagnosis for the failure mode that most
      // needs one, because there is no stderr to classify.
      const error = yield* status("signal")

      expect(error.code).toBe("unknown")
      expect(error.message).toBe("jj status: terminated by signal SIGKILL")
    }))

  it.live("decodes a code point split across two chunks instead of corrupting it", () =>
    Effect.gen(function*() {
      // The fake writes `caf` plus the FIRST byte of `é`, waits, then writes the
      // second byte. Decoding each chunk on its own turns one code point into
      // two replacement characters, in a diff or a status a run then journals.
      // `layerSpawner` never had the bug because `Stream.decodeText` carries
      // partial sequences across chunks, and the two layers must not disagree.
      process.env.FLOWS_FAKE_JJ = "utf8-split"

      expect(yield* run(Effect.flatMap(Jj, (jj) => jj.status()))).toBe("café au lait\n")
    }))

  it.live("counts output that is not UTF-8 by the bytes it received", () =>
    Effect.gen(function*() {
      // 22 MiB of one Latin-1 byte decodes to 66 MiB of replacement characters.
      process.env.FLOWS_FAKE_JJ = "latin1"
      const text = yield* run(Effect.flatMap(Jj, (jj) => jj.status()))
      expect(text).toHaveLength(22 * 1024 * 1024)
    }))

  it.live("kills a still-running `jj` when the fiber is interrupted", () =>
    Effect.gen(function*() {
      const marker = join(directory, "escaped")
      const started = `${marker}.started`
      const pidFile = `${marker}.pid`
      process.env.FLOWS_FAKE_JJ = "slow"
      process.env.FLOWS_FAKE_JJ_MARKER = marker

      // The absence of `marker` only proves the kill worked if the child was
      // demonstrably alive when the interrupt was delivered. Without this
      // positive control a spawn failure or a spawn delayed past the interrupt
      // leaves `marker` trivially absent and the cell passes for the wrong
      // reason (issue #162), so wait for the child's own started marker and
      // assert it immediately before interrupting.
      yield* (
        Effect.gen(function*() {
          const jj = yield* Jj
          const fiber = yield* Effect.forkChild(jj.status(), { startImmediately: true })
          yield* waitFor(started)
          expect(existsSync(started)).toBe(true)
          expect(existsSync(marker)).toBe(false)
          yield* Fiber.interrupt(fiber)
        }).pipe(Effect.provide(budgeted(NodeJj.layer)), inTemporaryDirectory)
      )
      // A fixed sleep sized the absence window against an unloaded machine, so a
      // delayed write from an unkilled child could land after the window closed
      // and the cell would pass for the wrong reason (issue #175). Wait for the
      // child process itself to disappear instead: the script writes `marker`
      // before exiting, so once the pid is gone the marker has either been
      // written or never will be, and the absence is a decided fact.
      const pid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10)
      expect(Number.isInteger(pid)).toBe(true)
      yield* (waitForExit(pid))

      expect(existsSync(marker)).toBe(false)
    }))

  it.live("does not signal a `jj` that already exited while its pipes are still held", () =>
    Effect.gen(function*() {
      const marker = join(directory, "orphan-finished")
      const started = `${marker}.started`
      const pidFile = `${marker}.pid`
      process.env.FLOWS_FAKE_JJ = "orphan"
      process.env.FLOWS_FAKE_JJ_MARKER = marker

      // `jj` exits immediately but a background descendant keeps stdout open, so
      // `close` never arrives and the call is still interruptible after the exit.
      //
      // A marker written immediately before shell exit still races Node's exit
      // observation. Wait for the recorded PID to disappear instead: once the
      // direct child has been reaped, `child.exitCode` is populated while the
      // descendant deliberately keeps the callback's pipes open (issue #170).
      yield* (
        Effect.gen(function*() {
          const jj = yield* Jj
          const fiber = yield* Effect.forkChild(jj.status(), { startImmediately: true })
          yield* waitFor(started)
          yield* waitFor(pidFile)
          const pid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10)
          expect(Number.isInteger(pid)).toBe(true)
          yield* waitForExit(pid)
          expect(existsSync(started)).toBe(true)
          expect(existsSync(marker)).toBe(false)
          yield* Fiber.interrupt(fiber)
        }).pipe(Effect.provide(budgeted(NodeJj.layer)), inTemporaryDirectory)
      )
      yield* (waitFor(marker))

      // Nothing was signalled, so the descendant ran to completion.
      expect(existsSync(marker)).toBe(true)
    }))
})

describe.skipIf(process.platform === "win32")("NodeJj spawn errors", () => {
  let previousPath: string | undefined
  let previousOverride: string | undefined

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "flows-unexecutable-jj-"))
    await writeFile(join(directory, "jj"), script)
    await chmod(join(directory, "jj"), 0o644)
    previousPath = process.env.PATH
    process.env.PATH = directory
    previousOverride = process.env.SMITHERS_JJ_PATH
    process.env.SMITHERS_JJ_PATH = join(directory, "jj")
  })

  afterAll(async () => {
    process.env.PATH = previousPath
    if (previousOverride === undefined) delete process.env.SMITHERS_JJ_PATH
    else process.env.SMITHERS_JJ_PATH = previousOverride
    await rm(directory, { recursive: true, force: true })
  })

  it.live("reports a non-executable override as `not_installed` with a permission hint", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(run(Effect.flatMap(Jj, (jj) => jj.status())))

      expect(error.code).toBe("not_installed")
      expect(error.cause).toMatchObject({ code: "EACCES" })
      expect(error.message).toContain(`Cannot execute the jj binary at ${join(directory, "jj")}.`)
      expect(error.message).toContain(`chmod +x '${join(directory, "jj")}'`)
    }))
})
