import { expect, it } from "vitest"
import { replayClock } from "../../src/cli/Stage.vibe"
import { replayRefusal } from "./replayRefusal.ts"

const result = { code: 3, stdout: "", stderr: "smithers-ci: replay: cannot run here\n" }
const clock = replayClock(0)
const first = clock.line(10_000) + "\n"
const later = clock.line(23_100) + "\n"

it("recognizes an immediate refusal and the same refusal after one or more preparation updates", () => {
  for (const prefix of ["", first, first + later]) {
    expect(replayRefusal({ ...result, stderr: prefix + result.stderr })).toEqual(result)
  }
})

it("preserves stray output, malformed updates and any change to the refusal or process result", () => {
  for (
    const stderr of [
      "warning\n" + first + result.stderr,
      first + "warning\n" + result.stderr,
      first.replace("preparing replay", "baseline") + result.stderr,
      first.replace("10s elapsed", "0s elapsed") + result.stderr,
      first.replace("10s elapsed", "9007199254740992s elapsed") + result.stderr,
      first.replace("10s elapsed", "010s elapsed") + result.stderr,
      first.replace("in 10s", "in 20s") + result.stderr,
      first.trimEnd() + result.stderr,
      first + first + result.stderr,
      later + first + result.stderr,
      first + result.stderr.replace("replay:", "inventory:")
    ]
  ) {
    expect(replayRefusal({ ...result, stderr }).stderr).toBe(stderr)
  }
  for (
    const stderr of [result.stderr.trimEnd(), result.stderr + later, result.stderr + "warning\n", result.stderr + "\n"]
  ) {
    expect(replayRefusal({ stderr: first + stderr, code: 1, stdout: "extra" })).toEqual({
      stderr,
      code: 1,
      stdout: "extra"
    })
  }
})
