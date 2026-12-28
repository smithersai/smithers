/**
 * A project's flow registry including the packs it keeps.
 *
 * `Registry.layer` freezes its pack list, so a host that stays up would go on
 * scanning a pack `smthrs pack remove` deleted and fail every later refresh.
 * Here each refresh reads and verifies the kept packs again, then builds one
 * ordinary registry over them.
 *
 * @since 1.0.0
 */

import { type Descriptor, type Discovery, type ExecutionSnapshot, Registry } from "@smthrs/registry"
import { Effect, type FileSystem, Layer, type Path, Ref, Semaphore } from "effect"
import { packageVersion } from "../Version.ts"
import * as PackStore from "./PackStore.ts"

/**
 * Discovers the project's own sources first, then its verified kept packs, so a
 * project flow always wins its name. A failed refresh keeps the last snapshot.
 * @since 1.0.0
 * @private
 */
export const layer = (options: {
  readonly root: string
  readonly sources: ReadonlyArray<Descriptor.Source>
  readonly snapshots: ExecutionSnapshot.Service
}) =>
  Layer.effect(Registry.Registry)(Effect.gen(function*() {
    const services = yield* Effect.context<Discovery.Discovery | FileSystem.FileSystem | Path.Path>()
    const scan = Effect.gen(function*() {
      const { packs, warnings } = yield* PackStore.installed(options.root)
      const registry = yield* Registry.make({
        sources: options.sources,
        snapshots: options.snapshots,
        ...(packs.length === 0
          ? {}
          : { packs: { installed: packs, runtimeVersion: packageVersion, lockfileRoot: options.root } })
      })
      return { registry, warnings }
    }).pipe(Effect.provideContext(services))
    const state = yield* Ref.make(yield* scan)
    const refreshing = yield* Semaphore.make(1)
    const current = <A, E>(read: (registry: Registry.Registry) => Effect.Effect<A, E>) =>
      Effect.flatMap(Ref.get(state), ({ registry }) => read(registry))
    return Registry.Registry.of({
      snapshots: options.snapshots,
      list: () => current((registry) => registry.list()),
      visible: () => current((registry) => registry.visible()),
      get: (name) => current((registry) => registry.get(name)),
      getOption: (name) => current((registry) => registry.getOption(name)),
      loadBody: (name, expected) => current((registry) => registry.loadBody(name, expected)),
      runPrompt: (name, input) => current((registry) => registry.runPrompt(name, input)),
      refresh: () => refreshing.withPermits(1)(Effect.flatMap(scan, (next) => Ref.set(state, next))),
      warnings: () =>
        Effect.flatMap(Ref.get(state), ({ registry, warnings }) =>
          Effect.map(registry.warnings(), (found) => [...found, ...warnings]))
    })
  }))
