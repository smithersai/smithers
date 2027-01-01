/**
 * Stream and exit handling shared by the process and VM adapters.
 *
 * @since 1.0.0
 */

import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import type * as PlatformError from "effect/PlatformError"
import { type ChildProcessHandle, ChildProcessSpawner } from "effect/process/ChildProcessSpawner"
import * as Stream from "effect/Stream"

/**
 * Collect complete pipe output as its exact bytes.
 *
 * @category processes
 * @since 1.0.0
 * @throws {never}
 */
export const bytesOf = (
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>
): Effect.Effect<Uint8Array, PlatformError.PlatformError> =>
  Effect.map(Stream.runCollect(stream), (chunks) => Buffer.concat(chunks))

/**
 * Decode complete pipe output as UTF-8, preserving leading byte order marks and characters split across chunks.
 *
 * @category processes
 * @since 1.0.0
 * @throws {never}
 */
export const textOf = (
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>
): Effect.Effect<string, PlatformError.PlatformError> =>
  Effect.map(bytesOf(stream), (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"))

/**
 * Recover the signal from the Node spawner's failure cause. Propagate other exit status failures unchanged.
 *
 * @category processes
 * @since 1.0.0
 * @throws {never}
 */
export const endOf = (
  handle: ChildProcessHandle
): Effect.Effect<{ readonly code: number | null; readonly signal: string | null }, PlatformError.PlatformError> =>
  Effect.map(handle.exitCode, (code) => ({ code: Number(code), signal: null })).pipe(
    Effect.catch((error) => {
      const signal = /receipt of signal: '(\w+)'/.exec(String(error.reason.cause))?.[1]
      return signal === undefined ? Effect.fail(error) : Effect.succeed({ code: null, signal })
    })
  )

/**
 * Use the caller's spawner and its containment policy. Supply Node services only for standalone callers.
 *
 * @category processes
 * @since 1.0.0
 * @throws {never}
 */
export const onHost = <A, E>(program: Effect.Effect<A, E, ChildProcessSpawner>): Effect.Effect<A, E> =>
  Effect.flatMap(Effect.serviceOption(ChildProcessSpawner), (host) =>
    Option.isSome(host)
      ? Effect.provideService(program, ChildProcessSpawner, host.value)
      : Effect.provide(program, NodeServices.layer))
