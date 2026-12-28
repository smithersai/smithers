/**
 * A host lends its own seat routing to a migration.
 *
 * `smthrs migrate` can resolve seats this package has no route for, such as a
 * signed-in Claude Code. These journeys prove the lent resolver is the one the
 * unit's agent and the completion judge ask, that it is asked for the
 * operator's `--seat`, and that its scope closes with the run.
 *
 * @since 1.0.0
 */
import { describe, expect, it } from "@effect/vitest"
import * as ScriptedJudge from "@smthrs/agent/ScriptedJudge"
import * as Seat from "@smthrs/agent/Seat"
import * as SeatResolver from "@smthrs/agent/SeatResolver"
import * as Command from "@smthrs/migrate/flow/Command"
import * as Layers from "@smthrs/migrate/flow/Layers"
import * as Evaluator from "@smthrs/model/Evaluator"
import * as Effect from "effect/Effect"
import { copyFixture, journeyHost } from "../fixtures/helpers.ts"

/** A host that has a login for no seat, and records what it was asked. */
const recordingHost = () => {
  const asked: Array<string> = []
  let closed = 0
  const seats: Layers.HostSeats = () =>
    Effect.gen(function*() {
      yield* Effect.addFinalizer(() => Effect.sync(() => closed++))
      return SeatResolver.make({
        resolve: (seat) =>
          Effect.sync(() => asked.push(seat)).pipe(
            Effect.andThen(Effect.fail(new Seat.SeatUnresolved({ seat, message: `host says no to ${seat}` })))
          )
      })
    })
  return { asked, closed: () => closed, seats }
}

describe("a host that lends its seats", () => {
  it.effect("is asked for the operator's seat by the unit's agent, and its scope closes with the run", () =>
    Effect.gen(function*() {
      const host = recordingHost()
      const report = yield* Command.runNode(
        { root: copyFixture("jsx-single"), mode: "apply", allowNoVcs: true, seat: "claude-code:opus" },
        { ...journeyHost, environment: {}, evaluator: ScriptedJudge.layer, seats: host.seats }
      )
      expect(report.exitCode).toBe(1)
      const followUps = report.followUps.map((entry) => entry.text).join("\n")
      expect(followUps).toContain("host says no to claude-code:opus")
      expect(followUps).not.toContain("No route is configured")
      expect(new Set(host.asked)).toEqual(new Set(["claude-code:opus"]))
      expect(host.closed()).toBeGreaterThan(0)
    }))

  it.effect("is not asked when the operator names no seat", () =>
    Effect.gen(function*() {
      const host = recordingHost()
      const report = yield* Command.runNode(
        { root: copyFixture("jsx-single"), mode: "apply", allowNoVcs: true },
        { ...journeyHost, environment: {}, evaluator: ScriptedJudge.layer, seats: host.seats }
      )
      expect(report.exitCode).toBe(1)
      expect(report.followUps.map((entry) => entry.text).join("\n")).toContain("--seat <provider:model>")
      expect(host.asked).toEqual([])
    }))

  it.effect("judges with the same seat when the host brings no evaluator", () =>
    Effect.gen(function*() {
      const host = recordingHost()
      const judge = yield* Evaluator.Evaluator.pipe(Effect.provide(Layers.layerNode({
        root: copyFixture("jsx-single"),
        commands: { typecheck: [], flowsDir: ".smithers/flows" },
        runStatePaths: [],
        verifyUnconfined: true,
        seat: "claude-code:opus",
        seats: host.seats
      })))
      const failure = yield* Effect.flip(judge.evaluate({ state: {}, questions: {} }))
      expect(failure.code).toBe("unreachable")
      expect(host.asked).toEqual(expect.arrayContaining(["claude-code:opus"]))
    }))
})
