/**
 * The runs of a collection's sync. A run that failed can be ended and started again under the same TanStack
 * collection.
 *
 * @since 0.2.0
 */

import type { SyncConfig } from "@tanstack/db"
import { fencedSession } from "./fence.ts"

type Sync = SyncConfig<object, string | number>["sync"]
type Started = Exclude<ReturnType<Sync>, void | (() => void)>

const started = (result: ReturnType<Sync>): Started => typeof result === "function" ? { cleanup: result } : result ?? {}

/**
 * TanStack DB restarts a failed collection only through `cleanup`, and a `cleanup` ends every live query over the
 * collection for good. A collection that goes from `error` back to `ready` recovers them instead. So a failed run is
 * cleaned up here, below the collection: its persistence forgets the failure, a new run restores the rows and resumes,
 * and the collection reads `error` until that run is ready.
 *
 * `failed` hears each failure once, with its cause.
 *
 * @private
 * @since 0.2.0
 */
export const runs = (failed: (cause: unknown) => void) => {
  let broken = false
  let listener: (() => void) | undefined
  let recover: (() => Promise<void> | undefined) | undefined
  const fail = (cause: unknown) => {
    broken = true
    listener?.()
    failed(cause)
  }
  return {
    around: (sync: Sync): Sync => (params) => {
      let closed = false
      let run = 0
      let restarting: Promise<void> | undefined
      const report = (cause: unknown) => {
        params.markError(cause)
        fail(cause)
      }
      const start = () => {
        const id = ++run
        const open = () => id === run
        return started(sync(fencedSession({
          ...params,
          markError: (cause?: unknown) => {
            if (open() && !closed) report(cause)
          }
        }, open)))
      }
      let current: Started
      broken = false
      try {
        current = start()
      } catch (cause) {
        // TanStack DB marks the collection failed itself, and keeps no run to restart.
        fail(cause)
        throw cause
      }
      recover = () => {
        if (!broken) return restarting
        // Cleared now, so a second caller joins this restart, and again below: an ending run can still fail.
        broken = false
        // A cleanup that rejects has still ended its run, as TanStack DB's own restart assumes.
        restarting ??= Promise.resolve().then(() => current.cleanup?.()).then(() => undefined, () => undefined).then(
          () => {
            restarting = undefined
            if (closed) return
            broken = false
            try {
              current = start()
            } catch (cause) {
              current = {}
              report(cause)
            }
          }
        )
        return restarting
      }
      return {
        cleanup: () => {
          closed = true
          recover = undefined
          return restarting ?? current.cleanup?.()
        },
        ...(current.loadSubset === undefined
          ? {}
          : { loadSubset: (demand) => current.loadSubset?.(demand) ?? true }),
        ...(current.unloadSubset === undefined
          ? {}
          : { unloadSubset: (demand) => current.unloadSubset?.(demand) })
      }
    },
    /** Starts a new run in place of a failed one, or joins the restart underway. Nothing when no run failed. */
    recover: (): Promise<void> | undefined => recover?.(),
    /** Calls `next` when the run fails, at once when it already has. One listener at a time. */
    watch: (next: () => void) => {
      listener = next
      if (broken) next()
      return () => {
        listener = undefined
      }
    }
  }
}
