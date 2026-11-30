import { Effect, Fiber, Layer, Scope, Stream } from "effect"
import type { TerminalSurface, TerminalSurfaceFactory } from "./TerminalMount.ts"

interface GhosttyModule {
  readonly GhosttyRuntime: {
    readonly browser: (url?: string | URL) => Layer.Layer<unknown, unknown>
  }
  readonly Terminal: {
    readonly make: (options?: Record<string, unknown>) => Effect.Effect<
      {
        readonly write: (data: string | Uint8Array) => Effect.Effect<void, unknown>
        readonly setReadOnly: (readOnly: boolean) => Effect.Effect<void, unknown>
        readonly focus: () => Effect.Effect<void, unknown>
        readonly mount: (container: HTMLElement) => Effect.Effect<unknown, unknown, Scope.Scope>
        readonly streams: {
          readonly input: Stream.Stream<string>
          readonly resize: Stream.Stream<{ readonly cols: number; readonly rows: number }>
        }
      },
      unknown,
      unknown
    >
  }
}

/**
 * Adapts `ghostty-effect` (Ghostty libghostty-vt WASM + Effect v4 / VibeLang) into the
 * `TerminalSurfaceFactory` consumed by `@effect/ui`'s `TerminalMount`.
 */
export const makeGhosttySurfaceFactory = (
  ghostty: GhosttyModule,
  wasmUrl?: string | URL,
): TerminalSurfaceFactory => {
  const runtimeLayer = ghostty.GhosttyRuntime.browser(wasmUrl)

  return async (container, options): Promise<TerminalSurface> => {
    const scope = await Effect.runPromise(Scope.make())
    const inputListeners = new Set<(data: string) => void>()
    const resizeListeners = new Set<(cols: number, rows: number) => void>()
    let latestSize: { cols: number; rows: number } | undefined

    const terminal = await Effect.runPromise(
      ghostty.Terminal.make({
        cols: 120,
        rows: 36,
        fontSize: 13,
        readOnly: options.readOnly,
        theme: {
          background: "#0b0d10",
          foreground: "#e6edf3",
          cursor: "#58a6ff",
        },
      }).pipe(Effect.provide(runtimeLayer), Scope.provide(scope)) as Effect.Effect<
        Awaited<ReturnType<typeof Object.assign>>,
        unknown
      >,
    )

    await Effect.runPromise(
      terminal.mount(container).pipe(Scope.provide(scope)),
    )

    const inputFiber = Effect.runFork(
      Stream.runForEach(terminal.streams.input, (data: string) =>
        Effect.sync(() => {
          for (const fn of inputListeners) fn(data)
        }),
      ),
    )

    const resizeFiber = Effect.runFork(
      Stream.runForEach(
        terminal.streams.resize,
        ({ cols, rows }: { readonly cols: number; readonly rows: number }) =>
          Effect.sync(() => {
            latestSize = { cols, rows }
            for (const fn of resizeListeners) fn(cols, rows)
          }),
      ),
    )

    return {
      replace: (data) => {
        // RIS resets the prior screen, cursor, attributes and scrollback before replay.
        void Effect.runPromise(terminal.write("\x1bc" + data).pipe(Effect.ignore))
      },
      write: (data) => {
        void Effect.runPromise(terminal.write(data).pipe(Effect.ignore))
      },
      setReadOnly: (readOnly) => {
        void Effect.runPromise(terminal.setReadOnly(readOnly).pipe(Effect.ignore))
      },
      focus: () => {
        void Effect.runPromise(terminal.focus().pipe(Effect.ignore))
      },
      onInput: (fn) => {
        inputListeners.add(fn)
        return () => inputListeners.delete(fn)
      },
      onResize: (fn) => {
        resizeListeners.add(fn)
        if (latestSize) fn(latestSize.cols, latestSize.rows)
        return () => resizeListeners.delete(fn)
      },
      dispose: () => {
        inputListeners.clear()
        resizeListeners.clear()
        void Effect.runFork(Fiber.interrupt(inputFiber))
        void Effect.runFork(Fiber.interrupt(resizeFiber))
        void Effect.runPromise(Scope.close(scope, Effect.void as never).pipe(Effect.ignore))
      },
    }
  }
}

/**
 * Loads `ghostty-effect` dynamically when bundled/installed in the browser environment.
 * Returns `null` if unavailable so `@effect/ui` falls back cleanly without crashing.
 */
export const tryLoadGhosttySurfaceFactory = async (): Promise<TerminalSurfaceFactory | null> => {
  try {
    const pkg = "ghostty-effect"
    const mod = (await import(/* @vite-ignore */ pkg)) as unknown as GhosttyModule
    if (mod && mod.GhosttyRuntime && mod.Terminal) {
      return makeGhosttySurfaceFactory(mod)
    }
    return null
  } catch {
    return null
  }
}
