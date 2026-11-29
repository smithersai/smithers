import { Mount, UiSchema } from "@effect/ui"
import { Effect, Fiber, Queue, Schema, Stream } from "effect"
import {
  CommitInfo,
  DriverLease,
  type TerminalClientMessage,
  type TerminalServerMessage,
} from "../protocol/Schemas.ts"

export const TerminalMountEvent = UiSchema.TaggedEnum({
  Connected: {},
  Disconnected: {},
  LeaseUpdated: {
    lease: DriverLease,
    youAreDriver: Schema.Boolean,
    canDrive: Schema.Boolean,
  },
  CommitObserved: {
    sandboxId: Schema.String,
    commit: CommitInfo,
  },
  TerminalError: {
    message: Schema.String,
  },
})
export type TerminalMountEvent = typeof TerminalMountEvent.Type

/**
 * Pluggable terminal surface interface so `ghostty-effect` mounts seamlessly into `@effect/ui`
 * (and degrades cleanly in headless/test environments).
 */
export interface TerminalSurface {
  readonly write: (data: string) => void
  readonly setReadOnly: (readOnly: boolean) => void
  readonly focus: () => void
  readonly onInput: (listener: (data: string) => void) => () => void
  readonly onResize: (listener: (cols: number, rows: number) => void) => () => void
  readonly dispose: () => void
}

export type TerminalSurfaceFactory = (
  container: HTMLElement,
  options: { readonly readOnly: boolean },
) => Promise<TerminalSurface> | TerminalSurface

/**
 * Default lightweight DOM fallback surface used only if `ghostty-effect` WASM isn't registered yet;
 * `main.ts` registers `ghostty-effect` as the active surface factory.
 */
const makeFallbackSurface: TerminalSurfaceFactory = (container, options) => {
  let readOnly = options.readOnly
  const inputListeners = new Set<(data: string) => void>()
  const resizeListeners = new Set<(cols: number, rows: number) => void>()

  const pre = document.createElement("pre")
  pre.tabIndex = 0
  pre.style.cssText =
    "width:100%;height:100%;margin:0;outline:none;overflow:auto;font-family:var(--font-mono);font-size:13px;line-height:1.4;color:#e6edf3;background:transparent;white-space:pre-wrap;word-break:break-word;"
  container.innerHTML = ""
  container.appendChild(pre)

  const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")

  const onKeyDown = (e: KeyboardEvent) => {
    if (readOnly) return
    let data: string | null = null
    if (e.key === "Enter") data = "\r"
    else if (e.key === "Backspace") data = "\x7f"
    else if (e.key === "Tab") data = "\t"
    else if (e.ctrlKey && e.key.length === 1) {
      const code = e.key.toUpperCase().charCodeAt(0) - 64
      if (code >= 1 && code <= 26) data = String.fromCharCode(code)
    } else if (e.key.length === 1 && !e.metaKey && !e.altKey) {
      data = e.key
    }
    if (data !== null) {
      e.preventDefault()
      for (const fn of inputListeners) fn(data)
    }
  }
  pre.addEventListener("keydown", onKeyDown)

  return {
    write: (chunk) => {
      pre.textContent = (pre.textContent ?? "") + stripAnsi(chunk)
      pre.scrollTop = pre.scrollHeight
    },
    setReadOnly: (next) => {
      readOnly = next
    },
    focus: () => pre.focus(),
    onInput: (fn) => {
      inputListeners.add(fn)
      return () => inputListeners.delete(fn)
    },
    onResize: (fn) => {
      resizeListeners.add(fn)
      return () => resizeListeners.delete(fn)
    },
    dispose: () => {
      pre.removeEventListener("keydown", onKeyDown)
      inputListeners.clear()
      resizeListeners.clear()
      pre.remove()
    },
  }
}

let activeSurfaceFactory: TerminalSurfaceFactory = makeFallbackSurface

export const registerTerminalSurfaceFactory = (factory: TerminalSurfaceFactory): void => {
  activeSurfaceFactory = factory
}

/**
 * `@effect/ui` `Mount.makeStream` binding a `<div class="sh-terminal-host">` to:
 * 1. `ghostty-effect` Canvas2D WASM terminal renderer
 * 2. Live WebSocket to the sandbox's `zmux` session coordinator
 * 3. Reactive `readOnly` & driver claim/release commands streamed from the Elm Model
 */
export const TerminalMount = Mount.makeStream(
  "TerminalMount",
  {
    args: {
      sandboxId: Schema.String,
      wsUrl: Schema.String,
      readOnly: Schema.Boolean,
      driverCommandSeq: Schema.Number,
      driverCommand: Schema.NullOr(Schema.Literals(["claim_driver", "release_driver"])),
    },
  },
  (node: HTMLDivElement, initialArgs, changes) =>
    Stream.callback<TerminalMountEvent>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let disposed = false
          let surface: TerminalSurface | null = null
          let ws: WebSocket | null = null
          let lastCmdSeq = initialArgs.driverCommandSeq
          let readOnly = initialArgs.readOnly
          const cleanups: Array<() => void> = []

          const emit = (ev: TerminalMountEvent) => {
            if (!disposed) Queue.offerUnsafe(queue, ev)
          }

          const send = (msg: TerminalClientMessage) => {
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify(msg))
            }
          }

          const connect = (wsUrl: string) => {
            if (ws) {
              try {
                ws.close()
              } catch {
                // ignore
              }
            }
            ws = new WebSocket(wsUrl)
            ws.addEventListener("open", () => {
              emit(TerminalMountEvent.Connected())
              surface?.focus()
            })
            ws.addEventListener("message", (event) => {
              try {
                const msg = JSON.parse(String(event.data)) as TerminalServerMessage
                switch (msg.type) {
                  case "replay":
                  case "output":
                    surface?.write(msg.data)
                    break
                  case "lease":
                    readOnly = !msg.youAreDriver
                    surface?.setReadOnly(readOnly)
                    emit(
                      TerminalMountEvent.LeaseUpdated({
                        lease: msg.lease,
                        youAreDriver: msg.youAreDriver,
                        canDrive: msg.canDrive,
                      }),
                    )
                    break
                  case "commit":
                    emit(
                      TerminalMountEvent.CommitObserved({
                        sandboxId: msg.sandboxId,
                        commit: msg.commit,
                      }),
                    )
                    break
                  case "error":
                    emit(TerminalMountEvent.TerminalError({ message: msg.message }))
                    break
                  default:
                    break
                }
              } catch {
                // ignore malformed frames
              }
            })
            ws.addEventListener("close", () => {
              emit(TerminalMountEvent.Disconnected())
            })
          }

          void Promise.resolve(activeSurfaceFactory(node, { readOnly })).then((created) => {
            if (disposed) {
              created.dispose()
              return
            }
            surface = created
            cleanups.push(
              created.onInput((data) => {
                if (!readOnly) send({ type: "input", data })
              }),
            )
            cleanups.push(
              created.onResize((cols, rows) => {
                if (!readOnly) send({ type: "resize", cols, rows })
              }),
            )
            connect(initialArgs.wsUrl)
          })

          // Follow reactive prop changes from @effect/ui without remounting the DOM host
          let currentSandboxId = initialArgs.sandboxId
          const changesFiber = Effect.runFork(
            Stream.runForEach(changes, (next) =>
              Effect.sync(() => {
                readOnly = next.readOnly
                surface?.setReadOnly(next.readOnly)
                if (next.sandboxId !== currentSandboxId) {
                  currentSandboxId = next.sandboxId
                  connect(next.wsUrl)
                }
                if (next.driverCommand && next.driverCommandSeq !== lastCmdSeq) {
                  lastCmdSeq = next.driverCommandSeq
                  send({ type: next.driverCommand })
                }
              }),
            ),
          )

          return () => {
            disposed = true
            void Effect.runFork(Fiber.interrupt(changesFiber))
            for (const fn of cleanups) fn()
            if (ws) {
              try {
                ws.close()
              } catch {
                // ignore
              }
            }
            surface?.dispose()
          }
        }),
        (cleanup) => Effect.sync(cleanup),
      ),
    ),
)
