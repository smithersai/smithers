/**
 * The staging path every input-channel-less provider feeds standard input
 * through.
 *
 * `AwsSandbox`, `VercelSandbox`, `DaytonaSandbox`, and `CloudflareSandbox` all
 * put a command's standard input in a temporary file outside the checkout because their transports
 * take a command line and nothing else, so a caller's script, patch, or
 * credential blob lives on the machine for as long as this module leaves it
 * there. The provider suites prove the happy path end to end; these cases
 * prove the ones a working transport never reaches.
 */
import { describe, expect, it } from "@effect/vitest"
import * as CommandLine from "@smthrs/kernel/CommandLine"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, posix } from "node:path"
import { stdinRedirect } from "../src/internal/stdinRedirect.ts"
import { ProviderError } from "../src/RemoteChildProcessSpawner/ProviderError.ts"

/**
 * A target that records what it was asked to do, and can fail the write the
 * way a chunked one does: after some of the bytes are already on the machine.
 */
const recorded = (options: { readonly failWrite?: boolean; readonly workdir?: string } = {}) => {
  const writes: Array<string> = []
  const removals: Array<string> = []
  return {
    writes,
    removals,
    target: {
      workdir: options.workdir ?? "/workspace/",
      writeFile: (path: string, _content: Uint8Array) => {
        writes.push(path)
        return options.failWrite === true
          ? Effect.fail(
            new ProviderError({ code: "unknown", message: "the fourth slice of the write failed" })
          )
          : Effect.void
      },
      remove: (path: string) => {
        removals.push(path)
        return Effect.void
      }
    }
  }
}

// Git for Windows mounts /tmp in the shell's filesystem. Use that same
// filesystem for the checkout name, upload, command and cleanup.
const checkout = Effect.gen(function*() {
  const cwd = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "smthrs-stdin redirect-"))),
    (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true }))
  )
  const shell = (script: string, input?: Uint8Array) => {
    const result = spawnSync("sh", ["-c", script], { cwd, input, encoding: "utf8", timeout: 5000 })
    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toBe("")
    return result.stdout
  }
  const workdir = shell("pwd -P").trim()
  expect(workdir).toMatch(/^\//)
  const writeFile = (path: string, content: Uint8Array) =>
    Effect.sync(() => {
      shell(`mkdir -p ${CommandLine.quote(posix.dirname(path))} && cat > ${CommandLine.quote(path)}`, content)
    })
  const remove = (path: string) =>
    Effect.sync(() => {
      shell(`rm -f ${CommandLine.quote(path)} && rmdir ${CommandLine.quote(posix.dirname(path))}`)
    })
  return { shell, target: { workdir, writeFile, remove } }
})

describe("stdinRedirect", () => {
  it.effect.each([
    "/tmp",
    "/tmp/",
    "/tmp/../tmp",
    "/tmp/.smthrs-stdin",
    "/tmp/.smthrs-stdin/child"
  ])("selects a disjoint staging directory for checkout %s", (workdir) =>
    Effect.gen(function*() {
      const { target, writes } = recorded({ workdir })
      yield* Effect.scoped(stdinRedirect(target)("cat", new Uint8Array([1])))
      expect(writes[0]).toMatch(/^\/var\/tmp\/\.smthrs-stdin\/[0-9a-f]{32}\/[0-9a-f]{32}$/)
    }))

  it.effect.each(["/", "//", "/tmp/.."])(
    "refuses staged input for root checkout %s before writing",
    (workdir) =>
      Effect.gen(function*() {
        const { target, writes, removals } = recorded({ workdir })
        const error = yield* Effect.flip(Effect.scoped(stdinRedirect(target)("cat", new Uint8Array([1]))))
        expect(error.code).toBe("spawn_error")
        expect(error.message).toContain("outside the checkout")
        expect(writes).toEqual([])
        expect(removals).toEqual([])
        expect(yield* Effect.scoped(stdinRedirect(target)("true", undefined))).toBe("true")
      })
  )

  for (
    const { command, name, stdout } of [
      { name: "a trailing comment", command: "cat # trailing comment", stdout: "staged input\n" },
      { name: "a final heredoc terminator", command: "cat <<EOF\nhello\nEOF", stdout: "hello\n" }
    ]
  ) {
    it.effect(`executes a command ending with ${name}`, () =>
      Effect.scoped(Effect.gen(function*() {
        const { shell, target } = yield* checkout
        const line = yield* stdinRedirect(target)(command, new TextEncoder().encode("staged input\n"))
        expect(shell(line)).toBe(stdout)
      })))
  }

  it.effect("keeps staged input outside the checkout even when removal fails", () =>
    Effect.scoped(Effect.gen(function*() {
      const { shell, target } = yield* checkout
      const files: Array<string> = []
      yield* Effect.addFinalizer(() => Effect.forEach(files, target.remove, { discard: true }))
      yield* Effect.scoped(Effect.gen(function*() {
        const line = yield* stdinRedirect({
          ...target,
          writeFile: (path, content) => {
            files.push(path)
            return target.writeFile(path, content)
          },
          remove: () => Effect.fail(new ProviderError({ code: "unknown", message: "removal failed" }))
        })("cat", new TextEncoder().encode("private input"))
        expect(shell(line)).toBe("private input")
        expect(files).toHaveLength(1)
        expect(posix.relative(target.workdir, files[0]!)).toMatch(/^\.\.\//)
      }))
      expect(shell(`cat ${CommandLine.quote(files[0]!)}`)).toBe("private input")
    })))

  it.effect("leaves a command with no input alone", () =>
    Effect.gen(function*() {
      const { removals, target, writes } = recorded()
      const line = yield* Effect.scoped(stdinRedirect(target)("cat", undefined))

      expect(line).toBe("cat")
      expect(writes).toEqual([])
      expect(removals).toEqual([])
    }))

  it.effect("stages input outside the workspace and takes it away when the scope closes", () =>
    Effect.gen(function*() {
      const { removals, target, writes } = recorded()
      const line = yield* Effect.scoped(
        Effect.tap(stdinRedirect(target)("cat > out", new Uint8Array([1, 2, 3])), () =>
          Effect.sync(() => {
            // The file is still there while the command that reads it runs.
            expect(removals).toEqual([])
          }))
      )
      const staged = writes[0]!

      expect(staged).toMatch(/^\/tmp\/\.smthrs-stdin\/[0-9a-f]{32}\/[0-9a-f]{32}$/)
      expect(line).toBe(`(\ncat > out\n) < ${CommandLine.quote(staged)}`)
      expect(removals).toEqual([staged])
    }))

  // The removal used to be registered by `Effect.acquireRelease` with the
  // write as its acquire, and Effect registers a release only after its
  // acquire SUCCEEDS. No bundled provider writes atomically: `AwsSandbox`
  // sends one `printf | base64 -d` per `ExecTransport.chunkBytes` bytes and
  // stops at the first non-zero status, so a session that dropped partway
  // through a 32 KiB input left the earlier chunks in the workspace with
  // nothing registered to remove them, for the life of the machine and across
  // a reattach. That is the leak the scoped staging exists to close, and it
  // has to be closed before the first byte is written rather than after the
  // last one.
  it.effect("removes the staging file when the write itself fails partway", () =>
    Effect.gen(function*() {
      const { removals, target, writes } = recorded({ failWrite: true })
      const exit = yield* Effect.exit(
        Effect.scoped(stdinRedirect(target)("cat", new Uint8Array([1, 2, 3])))
      )

      expect(Exit.isFailure(exit)).toBe(true)
      expect(writes).toHaveLength(1)
      expect(removals).toEqual(writes)
    }))

  it.effect("names every staged file differently, so a reattach cannot read the last one", () =>
    Effect.gen(function*() {
      const { target, writes } = recorded()
      const redirect = stdinRedirect(target)
      yield* Effect.scoped(
        Effect.andThen(
          redirect("first", new Uint8Array([1])),
          redirect("second", new Uint8Array([2]))
        )
      )

      expect(writes).toHaveLength(2)
      expect(new Set(writes).size).toBe(2)
    }))
})
