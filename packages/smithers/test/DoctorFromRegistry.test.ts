/**
 * `smthrs doctor` on a local project, straight off the discovery snapshot.
 *
 * `Cli.ts` takes `fromRegistry` for every local invocation, and the one suite
 * that reaches that branch, `UnifiedRootCommands.test.ts`, replaces the module
 * with a stub, so nothing executed the function itself. Two promises are worth
 * pinning: the report is built from the registry's own snapshot, descriptors
 * and warnings alike, and reading it opens no execution database, which is the
 * whole reason local diagnostics take this path instead of `fromControl`.
 */
import type * as Descriptor from "@smthrs/registry/Descriptor"
import * as Registry from "@smthrs/registry/Registry"
import * as RegistryError from "@smthrs/registry/RegistryError"
import { Cause, Effect, Exit, Layer } from "effect"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as Presentation from "../src/cli/Presentation.ts"
import * as DoctorCmd from "../src/commands/Doctor.ts"
import type * as Doctor from "../src/Doctor.ts"
import * as Project from "../src/Project.ts"

const staged: Array<string> = []

afterEach(() => {
  while (staged.length > 0) rmSync(staged.pop()!, { recursive: true, force: true })
})

const project = (): string => {
  const root = mkdtempSync(join(tmpdir(), "smithers-doctor-registry-"))
  staged.push(root)
  return root
}

/**
 * `fromRegistry` projects a descriptor onto `{ flowId, description }` and reads
 * nothing else, so the discovery metadata a real scan carries is left out on
 * purpose. This is the same shape `control/test/TestStack.ts` hands `ControlLive`.
 */
const descriptor = (name: string, description: string): Descriptor.FlowDescriptor =>
  ({ name, description }) as unknown as Descriptor.FlowDescriptor

const warning = (
  path: string,
  code: Descriptor.DiscoveryWarningCode,
  message: string
): Descriptor.DiscoveryWarning => ({ path, code, message }) as unknown as Descriptor.DiscoveryWarning

const check = (report: Doctor.Report, name: string) => report.checks.find((entry) => entry.name === name)

const runWith = (
  globals: Parameters<typeof DoctorCmd.fromRegistry>[0],
  root: string,
  descriptors: ReadonlyArray<Descriptor.FlowDescriptor>,
  warnings: ReadonlyArray<Descriptor.DiscoveryWarning>
): Promise<Doctor.Report> =>
  Effect.runPromise(
    DoctorCmd.fromRegistry(
      globals,
      () => Registry.layerNoop({ list: () => Effect.succeed(descriptors), warnings: () => Effect.succeed(warnings) })
    ).pipe(
      Effect.provideService(Project.ProjectRoot, root),
      Effect.provideService(Project.LegacyState, [])
    )
  )

const run = (
  root: string,
  descriptors: ReadonlyArray<Descriptor.FlowDescriptor>,
  warnings: ReadonlyArray<Descriptor.DiscoveryWarning>
): Promise<Doctor.Report> => runWith({ environment: {} }, root, descriptors, warnings)

describe("local diagnostics off the registry snapshot", () => {
  it("counts the discovered flows and leaves the reserved ones out", async () => {
    const root = project()
    const report = await run(root, [
      descriptor("review", "Review the working copy"),
      descriptor("release", "Cut a release"),
      // Reserved flows have no body, so counting one would report a flow that
      // can never run. `report` drops them before `Doctor.inspect` sees them.
      descriptor("system/steer", "Reserved")
    ], [])
    expect(check(report, "registry")).toMatchObject({ level: "ok", detail: "2 flows discovered" })
    // The snapshot is authoritative: no filesystem fallback ran against a root
    // that holds no `.smithers/flows/` directory at all.
    expect(existsSync(Project.flowsDirectory(root))).toBe(false)
  })

  it("warns when the snapshot is empty rather than walking the project", async () => {
    const root = project()
    const report = await run(root, [], [])
    expect(check(report, "registry")).toMatchObject({
      level: "warn",
      detail: `${Project.flowsDirectory(root)} yielded no discovered flows; discovery finds nothing`
    })
  })

  it("carries each discovery warning into its own check", async () => {
    const root = project()
    const report = await run(root, [descriptor("review", "Review the working copy")], [
      warning(".smithers/flows/broken/flow.mdx", "missing_description", "A flow needs a description")
    ])
    expect(check(report, "registry .smithers/flows/broken/flow.mdx")).toMatchObject({
      level: "warn",
      detail: "missing_description: A flow needs a description"
    })
  })

  it("inspects the hidden --backend flag, and the process environment when the invocation carries none", async () => {
    // `doctor` reports an unsupported backend as a check instead of refusing,
    // so the flag has to reach the environment `Doctor.inspect` reads.
    const flagged = await runWith({ environment: {}, backend: "mysql" }, project(), [], [])
    expect(check(flagged, "backend")).toMatchObject({ level: "fail" })
    vi.stubEnv("SMITHERS_BACKEND", "pglite")
    try {
      const inherited = await runWith({}, project(), [], [])
      expect(check(inherited, "backend")).toMatchObject({ level: "fail" })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  const withRegistry = (registry: Layer.Layer<Registry.Registry>, root: string) =>
    DoctorCmd.fromRegistry({ environment: {} }, () => registry).pipe(
      Effect.provideService(Project.ProjectRoot, root),
      Effect.provideService(Project.LegacyState, [])
    )

  it("reports a registry discovery cannot build as a failed check and keeps the rest of the report", async () => {
    const root = project()
    const failure = RegistryError.discoveryError({
      code: "read_failed",
      method: "scan",
      description: "smithers-jj-export is missing"
    })
    const report = await Effect.runPromise(
      withRegistry(Layer.effect(Registry.Registry)(Effect.die(failure)), root)
    )
    expect(check(report, "registry")).toEqual({ name: "registry", level: "fail", detail: failure.message })
    expect(check(report, "node")).toBeDefined()
  })

  it("still crashes on a defect that is not a discovery failure", async () => {
    const defect = new Error("unrelated defect")
    const exit = await Effect.runPromiseExit(
      withRegistry(Layer.effect(Registry.Registry)(Effect.die(defect)), project())
    )
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(defect)
  })

  it("opens no execution database", async () => {
    const root = project()
    await run(root, [descriptor("review", "Review the working copy")], [])
    expect(existsSync(join(root, ".flows"))).toBe(false)
  })

  // Discovery reads through the host platform, so a registry that discovers
  // flows says nothing about the filesystem helper a flow's first module load
  // needs. The doctor asks the helper itself.
  describe("the filesystem helper", () => {
    const withHelper = async <A>(binary: string, body: () => Promise<A>): Promise<A> => {
      const saved = process.env["SMITHERS_WORKSPACE_JJ_EXPORT_BINARY"]
      process.env["SMITHERS_WORKSPACE_JJ_EXPORT_BINARY"] = binary
      try {
        return await body()
      } finally {
        if (saved === undefined) delete process.env["SMITHERS_WORKSPACE_JJ_EXPORT_BINARY"]
        else process.env["SMITHERS_WORKSPACE_JJ_EXPORT_BINARY"] = saved
      }
    }

    it("fails the registry check when the configured helper is missing, with its install hint", async () => {
      const root = project()
      const missing = join(root, "no-such-smithers-jj-export")
      const report = await withHelper(
        missing,
        () => run(root, [descriptor("review", "Review the working copy")], [])
      )
      const registry = check(report, "registry")
      expect(registry?.level).toBe("fail")
      expect(registry?.detail).toContain(`SMITHERS_WORKSPACE_JJ_EXPORT_BINARY=${missing}`)
      expect(registry?.detail).toContain(
        "cargo build --locked --release --package smithers-ffi --bin smithers-jj-export"
      )
      // The rest of the report still runs, and no flow is claimed as discovered.
      expect(check(report, "node")).toBeDefined()
      expect(registry?.detail).not.toContain("flows discovered")
    })

    it("passes the registry check when the helper answers", async () => {
      const root = project()
      const report = await run(root, [descriptor("review", "Review the working copy")], [])
      expect(check(report, "registry")).toMatchObject({ level: "ok", detail: "1 flows discovered" })
    })
  })
})

describe("the login checks and what they suggest next", () => {
  const providers = async (environment: Record<string, string>) =>
    check(await runWith({ environment }, project(), [], []), "providers")

  it("reads a saved Codex login and a signed-in Claude Code, and prints neither", async () => {
    const home = project()
    writeFileSync(join(home, "auth.json"), JSON.stringify({ tokens: { access_token: "fixture-token" } }))
    const tools = join(home, "tools")
    mkdirSync(tools)
    writeFileSync(
      join(tools, "claude"),
      `#!/bin/sh\necho '{"loggedIn": true, "authMethod": "claude.ai", "subscriptionType": "max"}'\n`,
      { mode: 0o755 }
    )

    expect(await providers({ PATH: "", CODEX_HOME: home, SMITHERS_OPENAI_AUTH: "chatgpt" })).toMatchObject({
      level: "ok",
      detail: "Codex has a saved ChatGPT login; openai seats use the ChatGPT session"
    })
    expect(await providers({ PATH: `${tools}:/usr/bin:/bin`, CODEX_HOME: tools })).toMatchObject({
      level: "ok",
      detail: "Claude Code is signed in with a Claude max"
    })
    const none = await providers({ PATH: "", CODEX_HOME: tools })
    expect(none).toMatchObject({ level: "warn" })
    expect(none?.detail).toContain("Codex is not installed")
    expect(none?.detail).toContain("Claude Code is not installed")
  })

  it("suggests connecting a model, then a starter flow, and only what this machine can act on", () => {
    const report = {
      checks: [
        { name: "registry", level: "warn", detail: "" },
        { name: "providers", level: "warn", detail: "" }
      ]
    }
    const commands = (options: { readonly root?: string; readonly remote?: string }, data: Record<string, unknown>) =>
      Presentation.nextActions(data, { options }, DoctorCmd.followUps(options)).map(({ command }) => command)

    expect(commands({}, report)).toEqual(["tui", "init", "info"])
    // The TUI takes the project as an argument and has no --root.
    expect(commands({ root: "/a project" }, report)).toEqual([
      "tui '/a project'",
      "init --root '/a project'",
      "info --root '/a project'"
    ])
    expect(commands({ remote: "https://host.test" }, report)).toEqual(["info --remote https://host.test"])
    expect(commands({}, { checks: [{ name: "providers", level: "ok", detail: "" }] })).toEqual(["info"])
  })
})
