/**
 * What a cancelled `jj` invocation leaves on the machine.
 *
 * `NodeJj.layer` is the one layer in this package that starts a process
 * without a host spawner, which is exactly the shape a containment audit has
 * to account for: a child outside the spawner is outside the host's kill
 * policy and outside its `ProcessLedger`. The layer is still the right default
 * for a program that has no spawner to offer, so what has to be true of it is
 * narrower and provable: a cancelled invocation leaves no `jj` behind.
 *
 * `jj` is short-lived and starts no long-lived children of its own, which is
 * why signalling the process the layer holds is enough here: every command
 * this layer runs writes to a pipe, so jj starts no pager, and none of them
 * opens an editor, which `packages/smithers/flows/jj/test/NodeJj.test.ts` pins with a marker
 * on `JJ_EDITOR`. A host that wants a process GROUP killed composes
 * `layerSpawner` under a contained spawner instead; `@smthrs/platform-node`'s
 * `NodeHostContainment` suite pins that side.
 *
 * The `jj` under test is a shim on `PATH`: a real `jj` command finishes far
 * too quickly to be cancelled, and the subject is the cancellation, not jj.
 */
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import * as ProcessTable from "../../../../testing/src/ProcessTable.ts"
import { Jj } from "../src/Jj.ts"
import * as NodeJj from "../src/node/NodeJj.ts"
import { budgeted } from "./budgeted.ts"
import { compileFixture } from "./compileFixture.ts"
import { inTemporaryDirectory } from "./inTemporaryDirectory.ts"

const directory = realpathSync(mkdtempSync(join(tmpdir(), "flows-jj-lifetime-")))
const startedFile = join(directory, "started")
let marker: string

beforeAll(() => {
  const name = process.platform === "win32" ? "jj.exe" : "jj"
  marker = compileFixture(directory, name, "lifetime-probe.ts")
})
afterAll(() => rmSync(directory, { recursive: true, force: true }))

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Every process on this machine whose command line names the shim. */
const survivors = (): ReadonlyArray<string> =>
  ProcessTable.query({ columns: ["pid", "ppid", "args"] })
    .split("\n")
    .filter((line) => line.includes(marker))

/** Waits until nothing names the shim any more, or gives up after `budgetMs`. */
const waitForNoSurvivor = async (budgetMs: number): Promise<ReadonlyArray<string>> => {
  const deadline = Date.now() + budgetMs
  for (;;) {
    const found = survivors()
    if (found.length === 0) return found
    if (Date.now() > deadline) return found
    await sleep(20)
  }
}

/** Waits for the shim to say it is running. */
const waitForStart = async (): Promise<void> => {
  for (let attempt = 0; attempt < 1_500; attempt += 1) {
    try {
      if (readFileSync(startedFile, "utf8").trim() !== "") return
    } catch {
      // not written yet
    }
    await sleep(10)
  }
  throw new Error("the jj shim never started")
}

describe("NodeJj.layer", () => {
  it.live("leaves no jj behind when the invocation is cancelled", () =>
    Effect.gen(function*() {
      const previousPath = process.env["PATH"]
      const previousBinary = process.env.SMITHERS_JJ_PATH
      delete process.env.SMITHERS_JJ_PATH
      process.env["PATH"] = `${directory}${delimiter}${previousPath ?? ""}`
      try {
        const fiber = yield* Effect.forkChild(
          Effect.exit(Effect.flatMap(Jj, (jj) => jj.status())).pipe(
            Effect.provide(budgeted(NodeJj.layer)),
            inTemporaryDirectory
          ),
          { startImmediately: true }
        )
        yield* Effect.promise(waitForStart)
        const pid = Number(readFileSync(startedFile, "utf8"))
        expect(pid).toBeGreaterThan(0)
        expect(survivors().some((line) => Number(line.trim().split(/\s+/)[0]) === pid)).toBe(true)

        yield* Fiber.interrupt(fiber)

        // The layer holds the process it started, and cancelling the fiber is
        // what makes it use that handle. Nothing named the shim is left.
        expect(yield* Effect.promise(() => waitForNoSurvivor(3_000))).toEqual([])
      } finally {
        if (previousPath === undefined) delete process.env["PATH"]
        else process.env["PATH"] = previousPath
        if (previousBinary !== undefined) process.env.SMITHERS_JJ_PATH = previousBinary
      }
    }), 30_000)
})
