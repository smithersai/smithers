/**
 * `smthrs doctor`: the report, from either catalog source.
 *
 * @since 1.0.0
 */

import { openPackageIndex } from "@smthrs/build-cli/Cli"
import { findWorkspaceRoot } from "@smthrs/build-cli/PackageDiscovery"
import { Control as ControlService } from "@smthrs/control"
import * as ResolveJj from "@smthrs/jj/node/resolveJjBinary"
import * as AtomicFileSystem from "@smthrs/platform-node/AtomicFileSystem"
import type * as Registry from "@smthrs/registry/Registry"
import * as RegistryError from "@smthrs/registry/RegistryError"
import * as Target from "@smthrs/targets/Target"
import { Effect, type Layer } from "effect"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import * as Presentation from "../cli/Presentation.ts"
import * as Doctor from "../Doctor.ts"
import * as Failure from "../internal/Failure.ts"
import * as NodeControl from "../NodeControl.ts"
import * as Project from "../Project.ts"
import * as Providers from "../Providers.ts"
import * as Unsupported from "../Unsupported.ts"
import * as FlowCatalog from "./FlowCatalog.ts"
import * as Globals from "./Globals.ts"

/**
 * A catalog the registry could not produce, reported as a failed check.
 * @category models
 * @since 1.0.0
 */
export interface DiscoveryFailed {
  readonly failure: string
}

/**
 * The two subscription logins on this machine, read as the terminal reads them:
 * whether each exists, never its contents. A credential file that cannot be
 * read is that login's reason rather than a crash.
 */
const logins = async (environment: Providers.Host["environment"]): Promise<ReadonlyArray<Doctor.Login>> => {
  const host: Providers.Host = {
    environment,
    homeDirectory: homedir(),
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8")
      } catch {
        return undefined
      }
    },
    claudeCode: () => Providers.claudeCodeLogin(environment)
  }
  const read = async (
    provider: Doctor.Login["provider"],
    login: (host: Providers.Host) => Promise<{ readonly available: boolean; readonly reason: string }>
  ): Promise<Doctor.Login> => {
    try {
      const { available, reason } = await login(host)
      return { provider, available, reason }
    } catch (error) {
      return { provider, available: false, reason: Failure.operatorSentence(error) }
    }
  }
  return Promise.all([read("chatgpt", Providers.codexSubscription), read("claude", Providers.claudeCode)])
}

/**
 * What to run next, by what the report found: connect a model, scaffold a
 * flow, then inspect the workspace. A model comes first, since nothing else a
 * new person tries works without one. A remote host's report offers neither,
 * because both would act on this machine.
 * @category constructors
 * @since 1.0.0
 */
export const followUps = (
  { remote, root }: { readonly root?: string | undefined; readonly remote?: string | undefined }
): Presentation.FollowUps =>
(report) => {
  const checks = Array.isArray(report["checks"]) ? report["checks"] as ReadonlyArray<Doctor.Check> : []
  const warned = (name: string): boolean =>
    remote === undefined && checks.some((check) => check.name === name && check.level === "warn")
  return [
    ...(warned("providers")
      ? [{
        command: root === undefined ? "tui" : `tui ${Presentation.quote(root)}`,
        description: "Connect a model, or watch a practice repair without one",
        connection: false as const
      }]
      : []),
    ...(warned("registry") ? [{ command: "init", description: "Create a starter flow in this project" }] : []),
    { command: "info", description: "Inspect workspace and host configuration" }
  ]
}

/**
 * The report for one already-read catalog.
 * @category constructors
 * @since 1.0.0
 */
export const report = (
  catalog: Pick<FlowCatalog.FlowPage, "items" | "warnings"> | DiscoveryFailed,
  globals: Globals.Options,
  inspectLifecycle = true
): Effect.Effect<Doctor.Report> =>
  Effect.gen(function*() {
    // Doctor owns the unsupported-backend check. The shared guard would fail
    // before the report exists, so this verb prints the notices and lets
    // `Doctor.failed` decide the command status from the complete report.
    yield* Globals.notices(globals)
    const environment = globals.environment ?? process.env
    const projectRoot = yield* Project.ProjectRoot
    const inspected = Doctor.inspect({
      root: projectRoot,
      logins: yield* Effect.promise(() => logins(environment)),
      environment: globals.backend === undefined ? environment : { ...environment, SMITHERS_BACKEND: globals.backend },
      jj: ResolveJj.resolveJjBinary(),
      legacyPaths: yield* Project.LegacyState,
      ...("failure" in catalog
        ? { discoveryFailure: catalog.failure }
        : {
          discoveredFlows: catalog.items.filter((item) => !Unsupported.isReservedFlow(item.flowId)),
          discoveryWarnings: catalog.warnings
        })
    })
    const lifecycle = yield* Effect.promise(async (): Promise<ReadonlyArray<Doctor.Check>> => {
      if (!inspectLifecycle || await findWorkspaceRoot(projectRoot) === undefined) return []
      try {
        const index = await openPackageIndex({ workspace: projectRoot })
        if (index.factory?.factory.lifecycle !== undefined) return []
        const artifacts = index.resolve("//...").filter((row) => Target.metadata(row.target).lifecycle === "artifact")
        return artifacts.length === 0 ? [] : [{
          name: "artifact lifecycle",
          level: "warn",
          detail: `${artifacts.length} artifact targets declared without a lifecycle policy in FACTORY.ts`
        }]
      } catch {
        return [{
          name: "artifact lifecycle",
          level: "warn",
          detail: "Cannot inspect target lifecycle; run smthrs index //... for declaration diagnostics"
        }]
      }
    })
    return { ...inspected, checks: [...inspected.checks, ...lifecycle] }
  })

/**
 * Resolves the filesystem helper as an operation would. Flow discovery reads
 * through the host platform and never starts the helper, so a missing or
 * unusable `smithers-jj-export` would otherwise pass as `registry: ok` and
 * fail later, when a flow's module is first loaded. The failure text is a
 * discovery error's, carrying the helper's own diagnosis and install hint.
 */
const checkHelper = (root: string): string | undefined => {
  try {
    AtomicFileSystem.resolveHelper()
    return undefined
  } catch (cause) {
    return RegistryError.discoveryError({
      code: "read_failed",
      module: "AtomicFileSystem",
      method: "resolveHelper",
      path: root,
      description: cause instanceof Error ? cause.message : String(cause),
      cause
    }).message
  }
}

/**
 * Local diagnostics use the discovery snapshot without opening execution
 * databases. A registry that discovery cannot build, such as one whose
 * filesystem helper is missing, is a failed `registry` check rather than a
 * crash; any other defect still crashes.
 * @category constructors
 * @since 1.0.0
 */
export const fromRegistry = (
  globals: Globals.Options,
  registry: (root: string) => Layer.Layer<Registry.Registry> = NodeControl.layerRegistry
): Effect.Effect<Doctor.Report> =>
  Effect.gen(function*() {
    const helper = checkHelper(yield* Project.ProjectRoot)
    if (helper !== undefined) return yield* report({ failure: helper }, globals)
    const catalog = yield* FlowCatalog.discovered.pipe(
      Effect.provide(registry(yield* Project.ProjectRoot)),
      Effect.catchDefect((defect): Effect.Effect<DiscoveryFailed> =>
        defect instanceof RegistryError.DiscoveryError
          ? Effect.succeed({ failure: defect.message })
          : Effect.die(defect)
      )
    )
    return yield* report(catalog, globals)
  })

/**
 * Remote diagnostics read the catalog the selected control plane serves.
 * @category constructors
 * @since 1.0.0
 */
export const fromControl = (globals: Globals.Options) =>
  Effect.gen(function*() {
    const control = yield* ControlService.Control
    return yield* report(yield* FlowCatalog.read(control), globals, false)
  })
