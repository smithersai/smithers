import type * as Native from "#electrobun"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { DesktopUnavailable, DesktopWindow, layerWith } from "../src/BunDesktop.vibe"

it.each([false, true])("closes a rejected window before retrying (close throws: %s)", async (closeThrows) => {
  const closed: Array<number> = []
  let created = 0
  const native: typeof Native = {
    SMITHERS_BUN14_COMPAT: 3,
    PATHS: { RESOURCES_FOLDER: "" },
    Utils: { openExternal: () => false, openFileDialog: async () => [] },
    BrowserWindow: class {
      readonly id = ++created
      readonly webview = {
        setNavigationRules: () => {
          if (this.id === 1) throw new Error("private rules failure")
        }
      }
      close() {
        closed.push(this.id)
        if (this.id === 1 && closeThrows) throw new Error("private close failure")
      }
    }
  }

  await Effect.runPromise(
    Effect.gen(function*() {
      const desktop = yield* DesktopWindow
      const url = "https://example.invalid/"
      const failure = yield* Effect.flip(desktop.open(url))
      expect(failure).toBeInstanceOf(DesktopUnavailable)
      expect(closed).toEqual([1])
      yield* desktop.open(url)
      expect(closed).toEqual([1])
    }).pipe(Effect.provide(layerWith({ load: Effect.succeed(native) })))
  )
  expect(closed).toEqual([1, 2])
})
