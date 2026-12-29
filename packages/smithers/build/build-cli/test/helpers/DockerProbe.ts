import { Context, Effect } from "effect"
import * as NodeChildProcess from "node:child_process"

type Probe = (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly stdio: "ignore"; readonly timeout: number; readonly killSignal: "SIGKILL" }
) => Effect.Effect<{ readonly status: number | null; readonly error?: Error | undefined }>

/** The native process boundary; faults replace only this scoped service. */
export const DockerProbe = Context.Reference<{ readonly ci: boolean; readonly probe: Probe }>(
  "build-cli/test/DockerProbe",
  {
    defaultValue: () => ({
      ci: (process.env["CI"] ?? "") !== "",
      probe: (command, args, options) => Effect.sync(() => NodeChildProcess.spawnSync(command, args, options))
    })
  }
)

/**
 * A stalled prerequisite is a setup failure, never a successful skipped suite.
 *
 * On a CI host with the Docker CLI, so is a daemon that does not answer. A test
 * unit runs confined first, where the daemon's socket is out of reach: a unit
 * that skipped there would pass without running, and only a failure sends it to
 * the run outside confinement that reaches the daemon.
 */
export const dockerAvailableEffect = Effect.gen(function*() {
  const host = yield* DockerProbe
  const probe = yield* host.probe("docker", ["info"], {
    stdio: "ignore",
    timeout: 5000,
    killSignal: "SIGKILL"
  })
  if ((probe.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
    return yield* Effect.die(new Error("Docker availability probe timed out after 5000ms", { cause: probe.error }))
  }
  if (host.ci && probe.error === undefined && probe.status !== 0) {
    return yield* Effect.die(new Error(`The Docker CLI is installed but docker info exited ${probe.status}`))
  }
  return probe.status === 0
})

/** Synchronous suite-registration boundary using the real host by default. */
export const dockerAvailable = (): boolean => Effect.runSync(dockerAvailableEffect)
