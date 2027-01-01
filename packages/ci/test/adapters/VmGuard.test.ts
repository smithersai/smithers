import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as PlatformError from "effect/PlatformError"
import { ChildProcessSpawner, make as makeSpawner, makeHandle, ProcessId } from "effect/process/ChildProcessSpawner"
import * as Sink from "effect/Sink"
import * as Stream from "effect/Stream"
import { spawn } from "node:child_process"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { looseOverlay, scanSource } from "../../src/adapters/Languages.ts"
import {
  type Closure,
  guardModule,
  launch,
  requireSynchronous,
  trapEvidence,
  verdictOf
} from "../../src/adapters/Vm.ts"
import { armAssumptions, reduce } from "../../src/chain/index.ts"
import { foldAll, history, line, simpleWorld } from "../chain/harness.ts"
import { temp } from "../execution/host.ts"

/** The streams of descendants a launch left behind in its state directory. */
const childrenFiles = (root: string) =>
  Fs.readdirSync(Path.join(root, "state")).filter((name) => name.startsWith("vm-children-"))

const fixture = () => {
  const root = temp("vm")
  const write = (name: string, text: string) => {
    Fs.mkdirSync(Path.dirname(Path.join(root, name)), { recursive: true })
    Fs.writeFileSync(Path.join(root, name), text)
    return Path.join(root, name)
  }
  const lib = write("lib.mjs", "export const obj = {\n  shown() { return 1 },\n  hidden() { return 2 }\n}\n")
  const closure: Closure = {
    modules: [lib],
    reads: [Path.join(root, "data")],
    env: ["PATH"],
    probes: [{ file: lib, name: "hidden", assumption: "assume-hidden-unreachable" }]
  }
  const run = (entry: string) =>
    launch({
      stateDir: Path.join(root, "state"),
      entry,
      cwd: root,
      env: { PATH: String(process.env["PATH"]), SECRET_TOKEN: "canary-7f3" },
      closure
    })
  return { root, write, lib, closure, run }
}

describe("the synchronous VM guard (P11)", () => {
  it.effect("accepts a clean run that stays inside its closure", () =>
    Effect.gen(function*() {
      const { run, write } = fixture()
      write("data/in.txt", "ok")
      const entry = write(
        "clean.mjs",
        `import { readFileSync } from "node:fs"\nimport { obj } from "./lib.mjs"\n` +
          `console.log(obj.shown(), readFileSync(new URL("./data/in.txt", import.meta.url), "utf8"), process.env.PATH !== "")\n`
      )
      const guarded = yield* run(entry)
      expect(guarded).toMatchObject({ accepted: true, guard: "clean", traps: [], code: 0, stdout: "1 ok true\n" })
    }))

  it("arm 1: a static computed access widens the overlay before anything is pruned", () => {
    const source = `import { helper } from "./helper"\nexport const pick = (obj, key) => obj[key]()\n`
    expect(scanSource(source).map((v) => v.kind)).toEqual(["computed_access"])
    const proposed = looseOverlay({
      id: "app",
      source,
      deps: ["helper", "hidden"],
      resolve: (specifier) => specifier.slice(2)
    })!
    expect(proposed).toMatchObject({ omits: ["hidden"], status: "violated_static" })
    const state = foldAll(line(), history(2), simpleWorld(2))
    expect(armAssumptions(state.graph!, [{ ...proposed, site: "u1", omits: ["u0"] }])).toEqual([])
  })

  it.effect("arm 2: a module generated after planning that calls an unreachable function traps before its output", () =>
    Effect.gen(function*() {
      const { root, run, write } = fixture()
      const entry = write(
        "arm2.mjs",
        `import { writeFileSync } from "node:fs"\n` +
          `const generated = ${JSON.stringify(Path.join(root, "generated.mjs"))}\n` +
          `writeFileSync(generated, "import { obj } from './lib.mjs'\\nexport const run = () => obj.hidden()\\n")\n` +
          `const { run } = await import(generated)\nconsole.log(run())\n`
      )
      const guarded = yield* run(entry)
      expect(guarded.code).toBe(0)
      expect(guarded.accepted).toBe(false)
      // The planned entry computes what it imports, so it traps at load as well; planned modules are scanned too.
      expect(guarded.traps.map((t) => t.kind)).toEqual(["dynamic_code", "load", "entry"])
      expect(guarded.traps[2]!.detail).toBe("assume-hidden-unreachable")
      expect(Math.max(...guarded.traps.map((t) => t.seq))).toBeLessThan(guarded.outputs[0]!)
    }))

  it.effect("arm 3: a dynamic read outside the closure traps synchronously", () =>
    Effect.gen(function*() {
      const { root, run, write } = fixture()
      write("secret/key.txt", "s3cret")
      const entry = write(
        "arm3.mjs",
        `import { readFileSync } from "node:fs"\nconst dir = ${JSON.stringify(root)}\nconst dyn = "secret/key.txt"\n` +
          `const text = readFileSync(dir + "/" + dyn, "utf8")\nconsole.log(text.length)\n`
      )
      const guarded = yield* run(entry)
      expect([guarded.accepted, guarded.code, guarded.traps.map((t) => t.kind)]).toEqual([false, 0, ["read"]])
      expect(guarded.traps[0]!.seq).toBeLessThan(guarded.outputs[0]!)
    }))

  it.effect("arm 4: a dynamic import and a computed environment read both trap", () =>
    Effect.gen(function*() {
      const { run, write } = fixture()
      write("p/extra.mjs", "export const value = 3\n")
      const entry = write(
        "arm4.mjs",
        `const name = "extra"\nconst key = ["SECRET", "TOKEN"].join("_")\nconst token = process.env[key]\n` +
          `const { value } = await import("./p/" + name + ".mjs")\nconsole.log(value, token.length)\n`
      )
      const guarded = yield* run(entry)
      expect(guarded.accepted).toBe(false)
      expect(guarded.traps.map((t) => [t.kind, Path.basename(t.detail)])).toEqual([["dynamic_code", "arm4.mjs"], [
        "env",
        "SECRET_TOKEN"
      ], ["load", "extra.mjs"]])
    }))

  it.effect("the environment traps descriptor reads and membership, and lists only declared variables", () =>
    Effect.gen(function*() {
      const { run, write } = fixture()
      const descriptor = yield* run(write(
        "descriptor.mjs",
        `const d = Object.getOwnPropertyDescriptor(process.env, "SECRET_TOKEN")\nconsole.log(d === undefined)\n`
      ))
      expect(descriptor.traps.map((t) => [t.kind, t.detail])).toEqual([["env", "SECRET_TOKEN"]])
      expect(descriptor.accepted).toBe(false)
      const member = yield* run(write("member.mjs", `console.log("SECRET_TOKEN" in process.env)\n`))
      expect(member.traps.map((t) => [t.kind, t.detail])).toEqual([["env", "SECRET_TOKEN"]])
      // Enumerating the environment shows only what the closure declares, and traps nothing.
      const listed = yield* run(write(
        "listed.mjs",
        `console.log(JSON.stringify([Object.keys(process.env), Object.values(process.env).includes("canary-7f3"), ` +
          `JSON.stringify({ ...process.env }).includes("canary-7f3")]))\n`
      ))
      expect(listed).toMatchObject({ accepted: true, guard: "clean", traps: [] })
      expect(JSON.parse(listed.stdout)).toEqual([["PATH"], false, false])
    }))

  it.effect("probes arrow functions and names with regular-expression characters, and traps an unfound probe", () =>
    Effect.gen(function*() {
      const { root } = fixture()
      const lib = Path.join(root, "arrows.mjs")
      Fs.writeFileSync(
        lib,
        `export const block = async (a, b = (1)) => { return a + b }\n` +
          `export const expr = x => x * 2\nexport const none = () => 3\nexport const $odd = (y) => y\n`
      )
      const probes = [["block", "a-block"], ["expr", "a-expr"], ["none", "a-none"], ["$odd", "a-odd"]].map((
        [name, assumption]
      ) => ({ file: lib, name: name!, assumption: assumption! }))
      const entry = Path.join(root, "arrows-entry.mjs")
      Fs.writeFileSync(
        entry,
        `import { block, expr, none, $odd } from "./arrows.mjs"\n` +
          `console.log(await block(1), expr(2), none(), $odd(4))\n`
      )
      const guarded = yield* launch({
        stateDir: Path.join(root, "state"),
        entry,
        cwd: root,
        env: { PATH: String(process.env["PATH"]) },
        closure: { modules: [lib], reads: [], env: ["PATH"], probes }
      })
      expect(guarded.stdout).toBe("2 4 3 4\n")
      expect(guarded.traps.map((t) => t.detail)).toEqual(["a-block", "a-expr", "a-none", "a-odd"])
      // A probe whose function the guard cannot find cannot guard it: its assumption is treated as reached at load.
      const missing = yield* launch({
        stateDir: Path.join(root, "state"),
        entry,
        cwd: root,
        env: { PATH: String(process.env["PATH"]) },
        closure: {
          modules: [lib],
          reads: [],
          env: ["PATH"],
          probes: [{ file: lib, name: "absent", assumption: "gone" }]
        }
      })
      expect(missing.traps.map((t) => [t.kind, t.detail])).toEqual([["entry", "gone"]])
      expect(missing.accepted).toBe(false)
    }))

  it.effect("traps promise, stat, link and directory reads outside the closure", () =>
    Effect.gen(function*() {
      const { root, run, write } = fixture()
      const outside = write("outside/f.txt", "x")
      const entry = write(
        "stats.mjs",
        `import fs from "node:fs"\nimport { stat } from "node:fs/promises"\n` +
          `await stat(${JSON.stringify(outside)})\nawait fs.promises.access(${JSON.stringify(outside)})\n` +
          `fs.lstatSync(${JSON.stringify(outside)})\nfs.realpathSync(${JSON.stringify(outside)})\n` +
          `await fs.promises.readdir(${JSON.stringify(Path.join(root, "outside"))})\nconsole.log("done")\n`
      )
      const guarded = yield* run(entry)
      expect(guarded.traps.map((t) => t.kind)).toEqual(["read", "read", "read", "read", "read"])
      expect(guarded.accepted).toBe(false)
    }))

  it.effect("guards a Node child process the program starts, and traps a worker thread", () =>
    Effect.gen(function*() {
      const { closure, root, write } = fixture()
      const child = write("child.mjs", `console.log(process.env.SECRET_TOKEN)\n`)
      const entry = write(
        "parent.mjs",
        `import { execFileSync } from "node:child_process"\n` +
          `process.stdout.write(execFileSync(process.execPath, [${JSON.stringify(child)}], { encoding: "utf8" }))\n`
      )
      const run = (closed: Closure) =>
        launch({
          stateDir: Path.join(root, "state"),
          entry,
          cwd: root,
          env: { PATH: String(process.env["PATH"]), SECRET_TOKEN: "canary-7f3" },
          closure: closed
        })
      const guarded = yield* run({ ...closure, modules: [...closure.modules, child] })
      expect(guarded.code).toBe(0)
      expect(guarded.accepted).toBe(false)
      // The child never saw the undeclared variable, and its own guard reported the read on its own stream.
      expect(guarded.stdout).toBe("undefined\n")
      expect(guarded.traps.map((t) => [t.kind, t.detail])).toEqual([["env", "SECRET_TOKEN"]])
      expect(guarded.traps[0]!.pid).not.toBeUndefined()
      const clean = write("quiet.mjs", `console.log(process.env.PATH !== undefined)\n`)
      const quiet = write(
        "quiet-parent.mjs",
        `import { spawnSync } from "node:child_process"\n` +
          `process.stdout.write(spawnSync(process.execPath, [${JSON.stringify(clean)}]).stdout)\n`
      )
      const accepted = yield* launch({
        stateDir: Path.join(root, "state"),
        entry: quiet,
        cwd: root,
        env: { PATH: String(process.env["PATH"]) },
        closure: { ...closure, modules: [...closure.modules, clean] }
      })
      expect(accepted).toMatchObject({ accepted: true, guard: "clean", stdout: "true\n" })
      const threaded = write(
        "worker.mjs",
        `import { Worker } from "node:worker_threads"\n` +
          `new Worker("process.exit(0)", { eval: true }).on("exit", () => console.log("joined"))\n`
      )
      const worker = yield* launch({
        stateDir: Path.join(root, "state"),
        entry: threaded,
        cwd: root,
        env: { PATH: String(process.env["PATH"]) },
        closure
      })
      expect(worker.traps.map((t) => t.kind)).toEqual(["worker"])
      expect(worker.accepted).toBe(false)
    }))

  it("refuses a descendant stream that never closed or broke its order", () => {
    const exited = { code: 0, signal: null, stdout: "", stderr: "" }
    const line = (record: object) => JSON.stringify(record)
    const root = [line({ seq: 0, pid: 1, type: "armed" }), line({ seq: 1, pid: 1, type: "close", invalid: false })]
      .join("\n")
    expect(verdictOf(root, exited, "").accepted).toBe(true)
    expect(verdictOf(root, exited, line({ seq: 0, pid: 2, type: "armed" })).guard).toBe("no_handshake")
    expect(verdictOf(root, exited, line({ seq: 1, pid: 2, type: "armed" })).guard).toBe("side_channel")
    expect(verdictOf(root, exited, "nope").guard).toBe("side_channel")
    expect(verdictOf(root, exited, line({ seq: 0, pid: 2, type: "close", invalid: false })).guard).toBe("not_armed")
  })

  it.effect("arm 5: a child killed before its closing handshake is refused", () =>
    Effect.gen(function*() {
      const { run, write } = fixture()
      const entry = write("arm5.mjs", `console.log("partial result")\nprocess.kill(process.pid, "SIGKILL")\n`)
      const guarded = yield* run(entry)
      expect(guarded).toMatchObject({ accepted: false, guard: "no_handshake", traps: [], signal: "SIGKILL" })
      expect(guarded.stdout).toBe("partial result\n")
    }))

  it.live("an interrupted launch stops the guarded program and removes its children file", () =>
    Effect.gen(function*() {
      const { root, run, write } = fixture()
      const ready = Path.join(root, "ready")
      const entry = write(
        "hang.mjs",
        `import { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(ready)}, String(process.pid))\n` +
          `setInterval(() => {}, 1000)\n`
      )
      const running = yield* Effect.forkChild(run(entry))
      let pid = 0
      while (pid === 0) {
        yield* Effect.sleep("10 millis")
        if (Fs.existsSync(ready)) pid = Number(Fs.readFileSync(ready, "utf8"))
      }
      expect(childrenFiles(root)).toHaveLength(1)
      yield* Fiber.interrupt(running)
      expect(() => process.kill(pid, 0)).toThrow("ESRCH")
      expect(childrenFiles(root)).toEqual([])
    }))

  it.effect("starts Node only through the host's spawner, with no variable but those it is given", () =>
    Effect.gen(function*() {
      const { closure, root, write } = fixture()
      const entry = write("never.mjs", "")
      const asked: Array<unknown> = []
      const refusing = makeSpawner((command) => {
        if (command._tag === "StandardCommand") {
          const { cwd, env, extendEnv } = command.options
          asked.push([command.command, command.args.slice(2), cwd, extendEnv, Object.keys(env ?? {})])
        }
        return Effect.fail(PlatformError.systemError({ _tag: "PermissionDenied", module: "test", method: "spawn" }))
      })
      const refused = yield* Effect.flip(Effect.provideService(
        launch({
          stateDir: Path.join(root, "state"),
          entry,
          args: ["canary-argument"],
          cwd: root,
          env: { PATH: String(process.env["PATH"]) },
          closure
        }),
        ChildProcessSpawner,
        refusing
      ))
      expect(asked).toEqual([
        [process.execPath, [entry, "canary-argument"], root, false, ["PATH", "SMITHERS_VM_GUARD"]]
      ])
      expect(refused).toMatchObject({
        _tag: "VmError",
        reason: "the guarded program could not be run: PermissionDenied"
      })
      expect(childrenFiles(root)).toEqual([])
    }))

  it.effect("fails, rather than judging the channel, when the host cannot say how the program ended", () =>
    Effect.gen(function*() {
      const { closure, root, write } = fixture()
      const record = (fields: object) => Stream.make(new TextEncoder().encode(`${JSON.stringify(fields)}\n`))
      const losing = makeSpawner(() =>
        Effect.succeed(makeHandle({
          pid: ProcessId(12345),
          getInputFd: () => Sink.drain,
          // A channel that would be accepted had the program exited with zero.
          getOutputFd: () =>
            Stream.concat(record({ seq: 0, type: "armed" }), record({ seq: 1, type: "close", invalid: false })),
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          exitCode: Effect.fail(PlatformError.systemError({ _tag: "Unknown", module: "test", method: "exitCode" })),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void
        }))
      )
      const lost = yield* Effect.flip(Effect.provideService(
        launch({ stateDir: Path.join(root, "state"), entry: write("never.mjs", ""), cwd: root, env: {}, closure }),
        ChildProcessSpawner,
        losing
      ))
      expect(lost).toMatchObject({ _tag: "VmError", reason: "the guarded program could not be run: Unknown" })
    }))

  it.effect("a trap vetoes a zero exit, invalidates its assumption and opens one guard reconciliation", () =>
    Effect.gen(function*() {
      const { run, write } = fixture()
      const entry = write("trap.mjs", `import { obj } from "./lib.mjs"\nconsole.log(obj.hidden())\nprocess.exit(0)\n`)
      const guarded = yield* run(entry)
      expect([guarded.code, guarded.accepted, guarded.guard]).toEqual([0, false, "trapped"])
      const assumption = {
        id: "assume-hidden-unreachable",
        scope: "s",
        site: "u1",
        omits: ["u0"],
        guard: "g",
        coverage: "c",
        status: "proposed" as const
      }
      const world = { ...simpleWorld(2), assumptions: () => [assumption] }
      const state = foldAll(line(), history(3), world)
      expect(state.assumptions.map((a) => a.status)).toEqual(["armed"])
      const evidence = trapEvidence(guarded.traps[0]!, "c2", (trap) => trap.detail)
      const invalidated = reduce(state, { tag: "Invalidated", evidence })
      expect(invalidated.facts.slice(0, 2)).toEqual([
        "widened:assume-hidden-unreachable",
        expect.stringMatching(/^incident:guard:/)
      ])
      expect(invalidated.state.assumptions.map((a) => a.status)).toEqual(["violated_runtime"])
      expect(invalidated.requests.map((r) => r.demand.kind)).toEqual(["probe"])
    }))

  it.effect("negative control: exit-only coverage cannot veto a result, so it is refused as a guard", () =>
    Effect.gen(function*() {
      const { lib, root, run, write } = fixture()
      const entry = write(
        "late.mjs",
        `import { obj } from "./lib.mjs"\nprocess.stdout.write("result\\n")\n` +
          `setTimeout(() => { obj.hidden() }, 300)\n`
      )
      const coverage = Path.join(root, "coverage")
      // The result exists while the coverage directory is still empty: coverage is written only at exit.
      const timing = yield* Effect.callback<
        { readonly atResult: number; readonly atExit: number; readonly hidden: boolean }
      >(
        (resume) => {
          const child = spawn(process.execPath, [entry], {
            cwd: root,
            env: { PATH: String(process.env["PATH"]), NODE_V8_COVERAGE: coverage },
            stdio: ["ignore", "pipe", "pipe"]
          })
          let atResult = -1
          child.stdout.on("data", () => {
            if (atResult < 0) atResult = Fs.existsSync(coverage) ? Fs.readdirSync(coverage).length : 0
          })
          child.on("close", () => {
            const files = Fs.readdirSync(coverage).map((file) => Fs.readFileSync(Path.join(coverage, file), "utf8"))
            const hidden = files.some((text) =>
              (JSON.parse(text) as {
                result: Array<
                  { url: string; functions: Array<{ functionName: string; ranges: Array<{ count: number }> }> }
                >
              })
                .result.some((script) =>
                  script.url.endsWith(Path.basename(lib)) &&
                  script.functions.some((fn) => fn.functionName === "hidden" && fn.ranges[0]!.count > 0)
                )
            )
            resume(Effect.succeed({ atResult, atExit: files.length, hidden }))
          })
        }
      )
      expect(timing.atResult).toBe(0)
      expect(timing.atExit).toBeGreaterThan(0)
      expect(timing.hidden).toBe(true)
      // The timing assertion a guard must pass, evidence before the result is accepted, fails for coverage.
      const coverageVetoedInTime = timing.atResult > 0
      expect(coverageVetoedInTime).toBe(false)
      const guarded = yield* run(entry)
      expect(guarded.traps.map((t) => t.kind)).toEqual(["entry"])
      expect(guarded.accepted).toBe(false)
      expect(yield* Effect.flip(requireSynchronous("exit_coverage"))).toMatchObject({ _tag: "VmError" })
      yield* requireSynchronous("synchronous")
    }))

  it("refuses a side channel that was not armed, broke its order or did not close", () => {
    const exited = { code: 0, signal: null, stdout: "", stderr: "" }
    const line = (record: object) => JSON.stringify(record)
    expect(verdictOf("not json\n", exited).guard).toBe("side_channel")
    expect(
      verdictOf([line({ seq: 0, type: "armed" }), line({ seq: 2, type: "close", invalid: false })].join("\n"), exited)
        .guard
    )
      .toBe("side_channel")
    expect(verdictOf(line({ seq: 0, type: "output" }), exited).guard).toBe("not_armed")
    expect(verdictOf("", exited).guard).toBe("not_armed")
    expect(verdictOf(line({ seq: 0, type: "armed" }), exited).guard).toBe("no_handshake")
    expect(
      verdictOf([line({ seq: 0, type: "armed" }), line({ seq: 1, type: "close", invalid: true })].join("\n"), exited)
    )
      .toMatchObject({ guard: "trapped", accepted: false })
    const trap = { seq: 1, type: "trap", kind: "read", detail: "undeclared" }
    const trapped = [line({ seq: 0, type: "armed" }), line(trap), line({ seq: 2, type: "close", invalid: true })]
    const verdict = verdictOf(trapped.join("\n"), exited)
    expect(verdict.accepted).toBe(false)
    expect(verdict.traps).toStrictEqual([{ seq: 1, kind: "read", detail: "undeclared" }])
    const clean = [line({ seq: 0, type: "armed" }), line({ seq: 1, type: "close", invalid: false })].join("\n")
    expect(verdictOf(clean, exited).accepted).toBe(true)
    expect(verdictOf(clean, { ...exited, code: 1 })).toMatchObject({ guard: "clean", accepted: false })
    const state = temp("guard")
    expect(guardModule(state)).toBe(guardModule(state))
  })
})
