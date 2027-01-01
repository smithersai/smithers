import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { ChildProcessSpawner, make as makeSpawner, makeHandle } from "effect/process/ChildProcessSpawner"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"
import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import { DiskSpace } from "../../src/replay/Disk.vibe"
import { gigabyte } from "../../src/replay/DiskSpace.ts"
import { Options, Progress, run } from "../../src/replay/index.vibe"
import { afterCoordinatorLoss, plannerDirectory } from "../../src/replay/Replay.vibe"
import { tableFor, watchFor } from "../../src/replay/Stall.vibe"
import { commit, remove, temporary } from "../cli/repo.ts"
import { job, linkTargets, makeSmallRepository } from "./fixture.ts"
import { unconfined } from "./place.ts"
import { smallDisk } from "./SmallDisk.vibe"
import { parts } from "./TestParts.vibe"

const cli = fileURLToPath(new URL("../../../smithers/bin/smithers.mjs", import.meta.url))

it("gives the planner its mounted path on Linux and its private directory on macOS", () => {
  const machines = "/work/machines"
  const planner = "/work/planner-machines"
  expect(plannerDirectory({}, machines, planner)).toBe(machines)
  expect(plannerDirectory({ mac: ["/work/declared"] }, machines, planner)).toBe(planner)
})

it("retries a lost coordinator only before the replay has declared a stall", async () => {
  const watch = await Effect.runPromise(watchFor(1, tableFor()))
  const retry = Effect.succeed({ exitCode: 0, text: "completed" })
  expect(await Effect.runPromise(afterCoordinatorLoss(watch, retry))).toEqual({ exitCode: 0, text: "completed" })
  expect(await Effect.runPromise(Effect.flip(afterCoordinatorLoss(watch, retry, true))))
    .toMatchObject({ code: "command-failed", message: expect.stringContaining("interrupted after dispatch") })
  await Effect.runPromise(Ref.set(watch.stalled, true))
  const repeated = Effect.fail(new Error("a stalled target must not run again"))
  expect(await Effect.runPromise(afterCoordinatorLoss(watch, repeated))).toEqual({ exitCode: 124, text: "" })
})

it("rejects a generated declaration changed during preparation before starting a coordinator", async ({ onTestFinished }) => {
  const root = makeSmallRepository([job("check", "sh a.sh")])
  onTestFinished(() => remove(root))
  const failure = await Effect.runPromise(
    run({ root, commits: 1, modes: ["normal"] }, parts("none")).pipe(
      Effect.provideService(Options, {
        smthrs: [process.execPath, cli],
        reruns: 0,
        prepare: (directory) =>
          Effect.sync(() => {
            linkTargets(directory)
            // Even a valid declaration with a trailing newline differs from the one the replay checked.
            appendFileSync(join(directory, "WORKSPACE.smithers"), "\n")
          })
      }),
      Effect.provide(smallDisk(10_000_000_000, () => false)),
      Effect.provide(NodeServices.layer),
      Effect.flip
    )
  )
  expect(failure).toMatchObject({
    code: "invalid-document",
    message: "the generated declaration changed before execution"
  })
})

it(
  "streams each finished commit in report order with both the baseline and normal verdicts",
  async ({ onTestFinished }) => {
    const root = makeSmallRepository([job("check", "sh a.sh")])
    const output = temporary("replay-progress")
    onTestFinished(() => {
      remove(root)
      remove(output)
    })
    commit(root, "change the check", { "a.sh": "echo changed\n" })
    const stream = join(output, "commits.jsonl")
    const report = await Effect.runPromise(
      run({ root, commits: 2, modes: ["normal"] }, parts("none")).pipe(
        Effect.provideService(Options, {
          smthrs: [process.execPath, cli],
          reruns: 0,
          // The target itself uses Seatbelt. macOS refuses a second sandbox inside the replay.
          ...(process.platform === "darwin" ? { confine: unconfined } : {}),
          prepare: (directory) => Effect.sync(() => linkTargets(directory))
        }),
        Effect.provideService(Progress, {
          say: () => Effect.void,
          completed: (pair) => Effect.sync(() => appendFileSync(stream, JSON.stringify(pair) + "\n"))
        }),
        Effect.provide(smallDisk(10_000_000_000, () => false)),
        Effect.provide(NodeServices.layer)
      )
    )
    const commits = readFileSync(stream, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    expect(commits).toHaveLength(2)
    expect(commits).toEqual(report.commits)
    expect(commits.map(({ baseline, normal }) => [baseline.ok, normal.ok])).toEqual([[true, true], [true, true]])
  },
  540_000
)

it(
  "runs the targets in a new process when the coordinator is ineligible or dies before dispatch",
  async ({ onTestFinished }) => {
    const root = makeSmallRepository([job("check", "sh a.sh")])
    onTestFinished(() => remove(root))
    const said: Array<string> = []
    const cold: Array<string> = []
    const coordinators: Array<Effect.Effect<void>> = []
    let stopped = 0
    let stopping = Promise.resolve()
    const watched = Layer.effect(
      ChildProcessSpawner,
      Effect.gen(function*() {
        const real = yield* ChildProcessSpawner
        return makeSpawner((process) => {
          const args = process._tag === "StandardCommand" ? process.args.map(String) : []
          cold.push(...args.filter((arg) => arg.endsWith("-cold.json")))
          const spawned = real.spawn(process)
          if (!args.includes("--input-type=module")) return spawned
          return Effect.gen(function*() {
            const handle = yield* spawned
            const ended = yield* Deferred.make<void>()
            coordinators.push(
              handle.kill({ killSignal: "SIGKILL" }).pipe(
                Effect.andThen(Effect.exit(handle.exitCode)),
                // The replay learns of the exit when the output ends, which can be later than the exit itself.
                Effect.andThen(Deferred.await(ended)),
                Effect.andThen(Effect.sleep("250 millis")),
                Effect.ignore
              )
            )
            return makeHandle({
              ...handle,
              stdout: Stream.ensuring(handle.stdout, Deferred.succeed(ended, undefined))
            })
          })
        })
      })
    ).pipe(Layer.provide(NodeServices.layer))
    // A replay reads the free space after it chose its coordinator and before it gives it the targets. It also reads it
    // in the background, so only a coordinator that said it is ready is stopped: one stopped sooner is never chosen.
    const ready = () => said.filter((line) => line.startsWith("Build coordinator ready")).length
    const disk = Layer.succeed(DiskSpace, {
      // Two readings can overlap, and neither may pass while the other is stopping a coordinator.
      space: () =>
        Effect.promise(() =>
          stopping = stopping.then(async () => {
            while (stopped < ready()) await Effect.runPromise(coordinators[stopped++]!)
          })
        ).pipe(Effect.as({ free: 50 * gigabyte, total: 100 * gigabyte })),
      held: () => Effect.succeed(0)
    })
    const report = await Effect.runPromise(
      run({ root, commits: 1, modes: ["normal"] }, parts("none")).pipe(
        Effect.provideService(Options, {
          smthrs: [process.execPath, cli],
          reruns: 0,
          // Only the reading between choosing a coordinator and using it may stop one.
          diskTick: "1 hour",
          ...(process.platform === "darwin" ? { confine: unconfined } : {}),
          prepare: (directory) => Effect.sync(() => linkTargets(directory))
        }),
        Effect.provideService(Progress, {
          say: (line) => Effect.sync(() => said.push(line)),
          completed: () => Effect.void
        }),
        Effect.provide(disk),
        Effect.provide(watched),
        Effect.provide(NodeServices.layer)
      )
    )
    if (process.platform === "darwin") {
      // The target uses Seatbelt itself. With no outer jail, the replay cannot start a coordinator.
      expect(coordinators).toHaveLength(0)
      expect(ready(), said.join("\n")).toBe(0)
      expect(cold).toHaveLength(1)
    } else {
      expect(ready(), said.join("\n")).toBeGreaterThan(0)
      expect(cold).not.toEqual([])
    }
    expect(stopped).toBe(ready())
    expect(report.commits.map(({ normal }) => normal.ok)).toEqual([true])
  },
  540_000
)
