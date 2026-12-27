import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { rmSync } from "node:fs"
import { afterAll } from "vitest"
import type { Failure, ReplayParts, ReplayRequest } from "../../src/contract/Parts.vibe"
import { read } from "../../src/inventory/index.vibe"
import type { Host } from "../../src/native/index.vibe"
import { Options, type Probe, Progress } from "../../src/replay/index.vibe"
import { smthrs } from "./own.ts"
import { rows, scoreKeeping } from "./support.vibe"

type Parts = ReplayParts<Host>

/** The real reader, a fixed scorer, and a generator that must never be asked. */
export const partsFor = (first: string): Parts => ({
  read,
  files: () => Effect.fail({ code: "invalid-document", message: "nothing may be generated", part: "generate" }),
  rows,
  score: scoreKeeping("//:c", first)
})

export const request = (root: string, extra: Partial<ReplayRequest> = {}): ReplayRequest => ({
  root,
  commits: 1,
  modes: ["normal"],
  ...extra
})

export const failureOf = (attempt: Promise<unknown>): Promise<Failure> =>
  attempt.then(
    () => {
      throw new Error("the replay succeeded")
    },
    (cause: { readonly message: string }) => JSON.parse(JSON.stringify(cause)) as Failure
  )

// Keep roots and progress local to one suite. The six-commit history shares its
// progress across assertions. Other suites use their own copies and logs.
export const replayFixture = (machine: { readonly confine?: () => Probe } = {}) => {
  const made: Array<string> = []
  const keep = (root: string): string => {
    made.push(root)
    return root
  }
  afterAll(() => made.forEach((root) => rmSync(root, { recursive: true, force: true })))

  const said: Array<string> = []
  const host = Layer.mergeAll(
    Layer.succeed(Options, { smthrs: [smthrs], reruns: 1, prepare: () => Effect.void, ...machine }),
    Layer.succeed(Progress, { say: (line) => Effect.sync(() => void said.push(line)) })
  )
  const onNode = <A, E>(work: Effect.Effect<A, E, Host | Layer.Success<typeof host>>): Promise<A> =>
    Effect.runPromise(Effect.provide(work, Layer.provideMerge(host, NodeServices.layer)) as Effect.Effect<A, E>)

  return { keep, said, onNode }
}
