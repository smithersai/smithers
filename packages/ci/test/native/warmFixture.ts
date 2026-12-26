import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { execFile } from "node:child_process"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { afterAll, beforeAll } from "vitest"
import type { Failure, ReplayParts, ReplayRequest } from "../../src/contract/Parts.vibe"
import type { ReplayReport } from "../../src/contract/ReplayReport.vibe"
import { read } from "../../src/inventory/index.vibe"
import { type Host, own } from "../../src/native/index.vibe"
import { Options, Progress } from "../../src/replay/index.vibe"
import { unconfined } from "../replay/place.ts"
import { ownFiles as filesFor } from "./own.ts"
import { git, temporary } from "./repo.ts"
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

  // Parity exercises the source launcher. Here every install uses the same
  // freshly built CLI, while each replay still owns its homes and target caches.
  const stage = keep(temporary("warm-cli"))
  const smthrs = join(stage, "cli/bin/smithers.mjs")
  const ownFiles = () => filesFor(smthrs)
  beforeAll(async () => {
    const script = fileURLToPath(new URL("./stageBuildCli.mjs", import.meta.url))
    await promisify(execFile)(process.execPath, [script, stage])
  }, 120_000)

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
