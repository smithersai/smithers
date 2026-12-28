import { Effect } from "effect"
import { expect, it } from "vitest"
import { dockerAvailableEffect, DockerProbe } from "./helpers/DockerProbe.ts"

it("fails a stalled bounded native Docker probe instead of skipping its tests", () => {
  const error = Object.assign(new Error("Docker probe timed out"), { code: "ETIMEDOUT" })
  const attempts: Array<unknown> = []
  expect(() =>
    Effect.runSync(dockerAvailableEffect.pipe(
      Effect.provideService(DockerProbe, {
        ci: false,
        probe: (command, args, options) => {
          attempts.push({ command, args, options })
          return Effect.succeed({ status: null, error })
        }
      })
    ))
  ).toThrow("Docker availability probe timed out after 5000ms")
  expect(attempts).toEqual([{
    command: "docker",
    args: ["info"],
    options: { stdio: "ignore", timeout: 5000, killSignal: "SIGKILL" }
  }])
})

const available = (ci: boolean, probe: { readonly status: number | null; readonly error?: Error }) =>
  Effect.runSync(dockerAvailableEffect.pipe(
    Effect.provideService(DockerProbe, { ci, probe: () => Effect.succeed(probe) })
  ))

it.each([0, 1, null])("reports Docker availability for status %s on a developer's host", (status) => {
  expect(available(false, { status })).toBe(status === 0)
})

it.each([1, null])("fails on a CI host whose installed Docker answers with status %s", (status) => {
  expect(() => available(true, { status })).toThrow(`docker info exited ${status}`)
})

it("skips on a CI host without Docker, and runs on one whose daemon answers", () => {
  const missing = Object.assign(new Error("spawnSync docker ENOENT"), { code: "ENOENT" })
  expect(available(true, { status: null, error: missing })).toBe(false)
  expect(available(true, { status: 0 })).toBe(true)
})
