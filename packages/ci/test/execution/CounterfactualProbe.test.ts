import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fs from "node:fs"
import * as Path from "node:path"
import type { BuildEngine } from "../../src/adapters/Build.ts"
import { isolate } from "../../src/adapters/Git.ts"
import { makeBuildRunner } from "../../src/adapters/Runner.ts"
import { counterfactualOf, gitDirOf, type JobContext } from "../../src/api/LocalRuntime.ts"
import { RunnerError } from "../../src/ports/index.ts"
import { gitIn, repository, temp } from "./host.ts"

// Counterfactual probes never reach the build when their tree cannot exist; the engine refuses any call.
const engine: BuildEngine = {
  discover: () => Promise.reject(new Error("the engine must not run")),
  runWithEvidence: () => Promise.reject(new Error("the engine must not run"))
}

const runner = (overrides: Partial<Parameters<typeof makeBuildRunner>[0]>) =>
  makeBuildRunner({
    engine,
    issuer: "host",
    platform: "linux-x64",
    hostStateDir: "/nonexistent",
    environment: {},
    state: () => Effect.fail(new RunnerError({ reason: "lost", key: "state" })),
    checkoutOf: () => Effect.fail(new RunnerError({ reason: "unavailable", key: "checkout" })),
    record: () => Effect.void,
    ...overrides
  })

const minus = {
  kind: "probe" as const,
  bracket: "b",
  oid: "tip",
  predicate: "q",
  counterfactual: { base: "tip", apply: [], revert: ["suspect"] }
}

describe("counterfactual reconciliation probes", () => {
  it.effect("answer infra without a tree builder, never the as-is commit", () =>
    Effect.gen(function*() {
      const reply = yield* runner({}).probe("p", minus)
      expect(reply.payload).toEqual({ outcome: "infra", fingerprint: null })
      expect(reply.subject).toBe("b")
    }))

  it.effect("answer infra when the counterfactual tree cannot be built", () =>
    Effect.gen(function*() {
      const built: Array<unknown> = []
      const reply = yield* runner({
        counterfactual: (base, apply, revert) =>
          Effect.sync(() => built.push([base, apply, revert])).pipe(
            Effect.andThen(Effect.fail(new RunnerError({ reason: "unavailable", key: "revert" })))
          )
      }).probe("p", minus)
      expect(built).toEqual([["tip", [], ["suspect"]]])
      expect(reply.payload).toEqual({ outcome: "infra", fingerprint: null })
    }))

  it.effect("build the named tree instead of checking out the probed commit", () =>
    Effect.gen(function*() {
      const built: Array<unknown> = []
      const alone = { ...minus, oid: "suspect", counterfactual: { base: "anchor", apply: ["suspect"], revert: [] } }
      const error = yield* Effect.flip(
        runner({
          counterfactual: (base, apply, revert) =>
            Effect.sync(() => {
              built.push([base, apply, revert])
              return "/tree"
            })
        }).probe("p", alone)
      )
      // The built tree is what runs next: the line's state is read only after it exists.
      expect(built).toEqual([["anchor", ["suspect"], []]])
      expect(error.reason).toBe("lost")
    }))

  it.effect("fail an as-is probe whose checkout is unavailable", () =>
    Effect.gen(function*() {
      const { counterfactual: _, ...asIs } = minus
      const error = yield* Effect.flip(runner({}).probe("p", asIs))
      expect(error.reason).toBe("unavailable")
    }))

  it.effect("revert the suspect as smithers-ci, never as the account the host runs under", () =>
    Effect.gen(function*() {
      const stateDir = temp("counterfactual")
      const checkout = Path.join(stateDir, "checkout")
      const [, suspect, tip] = repository(checkout, 3)
      // The tree builder reads only the host's state directory.
      const context = { stateDir } as JobContext
      yield* isolate(gitDirOf(context), checkout, "origin")
      const tree = yield* counterfactualOf(context, tip!.oid, [], [suspect!.oid])
      expect(["f0.txt", "f1.txt", "f2.txt"].filter((file) => Fs.existsSync(Path.join(tree, file)))).toEqual([
        "f0.txt",
        "f2.txt"
      ])
      // An account with no full name or mail domain, such as a hosted Linux runner's, gives Git no author to guess.
      expect(gitIn(tree, "log", "-1", "--format=%an <%ae>")).toBe("smithers-ci <ci@smithers.invalid>")
    }).pipe(Effect.scoped))
})
