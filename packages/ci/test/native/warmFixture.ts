import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { rmSync } from "node:fs"
import { afterAll } from "vitest"
import type { Failure, ReplayParts, ReplayRequest } from "../../src/contract/Parts.vibe"
import type { ReplayReport } from "../../src/contract/ReplayReport.vibe"
import { read } from "../../src/inventory/index.vibe"
import { type Host, own } from "../../src/native/index.vibe"
import { Options, Progress } from "../../src/replay/index.vibe"
import { unconfined } from "../replay/place.ts"
import { buildCliFixture } from "./buildCliFixture.ts"
import { git } from "./repo.ts"
import { rows, scoreKeeping } from "./support.vibe"

// Each suite owns a freshly built CLI and a separate set of repositories,
// progress events, homes and caches. Keep the real installs in every mode.
export const warmFixture = () => {
  const made: Array<string> = []
  const keep = (root: string): string => {
    made.push(root)
    return root
  }
  afterAll(() => made.forEach((root) => rmSync(root, { recursive: true, force: true })))

  const { ownFiles, smthrs } = buildCliFixture()

  const parts: ReplayParts<Host> = {
    read,
    files: () => Effect.fail({ code: "invalid-document", message: "nothing may be generated", part: "generate" }),
    rows,
    score: scoreKeeping("//:c", "none")
  }

  const said: Array<string> = []
  const host = Layer.mergeAll(
    // On hosts using whole-process samples, a warm CLI can start and finish
    // between two default samples. Read often enough to assert real CPU usage.
    Layer.succeed(Options, {
      smthrs: ["never-used"],
      reruns: 1,
      prepare: () => Effect.void,
      confine: unconfined,
      cpuTick: "100 millis"
    }),
    Layer.succeed(Progress, { say: (line: string) => Effect.sync(() => void said.push(line)) })
  )

  const replay = (
    root: string,
    commits: number,
    extra: Partial<ReplayRequest> = {},
    given: ReplayParts<Host> = parts
  ): Promise<ReplayReport> =>
    Effect.runPromise(
      own({ root, commits, modes: ["normal"], warm: true, ...extra }, given, "WORKSPACE.ts").pipe(
        Effect.provide(Layer.provideMerge(host, NodeServices.layer))
      ) as Effect.Effect<ReplayReport, Failure>
    )

  const short = (root: string, revision: string): string => git(root, "rev-parse", revision).trim().slice(0, 7)

  return { keep, smthrs, ownFiles, parts, said, replay, short }
}
