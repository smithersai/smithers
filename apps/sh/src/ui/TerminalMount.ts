import { Mount, UiSchema } from "@effect/ui"
import { Effect, Fiber, Queue, Schema, Stream } from "effect"
import { TerminalKey } from "../protocol/TerminalInput.ts"
import {
  CommitInfo,
  DriverLease,
  type TerminalClientMessage,
  TerminalServerMessage,
} from "../protocol/Schemas.ts"

/** One attempt's open/native-readiness deadline; reconnect is always explicit. */
export const TERMINAL_HANDSHAKE_TIMEOUT_MS = 90_000

export const TerminalMountEvent = UiSchema.TaggedEnum({
  Connecting: {},
  Connected: {},
  Disconnected: {},
  SessionStopped: { message: Schema.String },
  SessionEnded: { message: Schema.String },
  SessionStopping: {},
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
  readonly replace: (data: string) => void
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
export const makeFallbackSurface: TerminalSurfaceFactory = (container, options) => {
  let readOnly = options.readOnly
  const inputListeners = new Set<(data: string) => void>()
  const resizeListeners = new Set<(cols: number, rows: number) => void>()

  const pre = document.createElement("pre")
  pre.tabIndex = 0
  pre.setAttribute("aria-label", "Terminal")
  pre.style.cssText =
    "width:100%;height:100%;margin:0;outline:none;overflow:auto;font-family:var(--font-mono);font-size:13px;line-height:1.4;color:#e6edf3;background:transparent;white-space:pre-wrap;word-break:break-word;"
  container.innerHTML = ""
  container.appendChild(pre)

  const keys: Readonly<Record<string, string>> = {
    Enter: "\r",
    Tab: "\t",
    Backspace: TerminalKey.backspace,
    Delete: TerminalKey.delete,
    ArrowLeft: TerminalKey.left,
    ArrowRight: TerminalKey.right,
    ArrowUp: TerminalKey.up,
    ArrowDown: TerminalKey.down,
    Home: TerminalKey.home,
    End: TerminalKey.end,
  }
  const input = (data: string) => {
    for (const fn of inputListeners) fn(data)
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (readOnly || e.defaultPrevented || e.isComposing || e.metaKey || e.altKey) return
    let data: string | undefined
    if (e.ctrlKey && e.key.length === 1 && e.key.toLowerCase() !== "v") {
      const code = e.key.toUpperCase().charCodeAt(0) - 64
      if (code >= 1 && code <= 26) data = String.fromCharCode(code)
    } else if (!e.ctrlKey && !e.shiftKey && Object.hasOwn(keys, e.key)) {
      data = keys[e.key]
    }
    if (!e.ctrlKey && Array.from(e.key).length === 1) data = e.key
    if (data !== undefined) {
      e.preventDefault()
      input(data)
    }
  }
  const onPaste = (e: ClipboardEvent) => {
    e.preventDefault()
    if (readOnly) return
    const text = e.clipboardData?.getData("text/plain").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    if (text) input(text)
  }
  const caret = document.createElement("span")
  caret.setAttribute("aria-hidden", "true")
  caret.dataset.terminalCursor = ""
  caret.style.cssText = "border-left:2px solid currentColor;margin-right:-2px;pointer-events:none"
  let transcript = ""
  let pending = ""
  let cursor = 0
  let saved: number | undefined
  const render = () => {
    if (readOnly) pre.textContent = transcript
    else pre.replaceChildren(transcript.slice(0, cursor), caret, transcript.slice(cursor))
    pre.scrollTop = pre.scrollHeight
  }
  const append = (chunk: string) => {
    // A replay and a stream of arbitrary WebSocket chunks use the same decoder.
    const data = pending + chunk
    pending = ""
    for (const part of data.matchAll(/[^\r\x1b]+|\r\n?|\x1b(?:\[[0-?]*[ -/]*[@-~]?)?/g)) {
      const token = part[0]
      if (token === "\r" || token === "\x1b" || /^\x1b\[[0-?]*[ -/]*$/.test(token)) {
        if (part.index + token.length === data.length && token.length <= 64) pending = token
      } else if (token === "\x1b[2K") {
        transcript = transcript.slice(0, transcript.lastIndexOf("\n") + 1)
        cursor = transcript.length
        saved = undefined
      } else if (token === "\x1b[s") {
        saved = cursor
      } else if (token === "\x1b[u" && saved !== undefined) {
        cursor = saved
      } else if (/^\x1b\[\d*D$/.test(token)) {
        const count = Number(token.slice(2, -1)) || 1
        cursor = Math.max(transcript.lastIndexOf("\n") + 1, cursor - count)
      } else if (!token.startsWith("\x1b")) {
        transcript += token === "\r\n" ? "\n" : token
        cursor = transcript.length
      }
    }
    const excess = transcript.length - 65536
    if (excess > 0) {
      transcript = transcript.slice(excess)
      cursor = Math.max(0, cursor - excess)
      if (saved !== undefined) saved = Math.max(0, saved - excess)
    }
    render()
  }
  pre.addEventListener("keydown", onKeyDown)
  pre.addEventListener("paste", onPaste)
  let lastSize: { cols: number; rows: number } | undefined
  const measure = () => {
    const style = getComputedStyle(pre)
    const fontSize = Number.parseFloat(style.fontSize) || 13
    const context = document.createElement("canvas").getContext("2d")
    if (context) context.font = style.font
    const cellWidth = context?.measureText("M").width || fontSize * 0.6
    const lineHeight = Number.parseFloat(style.lineHeight) || fontSize * 1.4
    const size = { cols: Math.max(1, Math.floor(pre.clientWidth / cellWidth)), rows: Math.max(1, Math.floor(pre.clientHeight / lineHeight)) }
    if (size.cols === lastSize?.cols && size.rows === lastSize.rows) return
    lastSize = size
    for (const listener of resizeListeners) listener(size.cols, size.rows)
  }
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure)
  observer?.observe(pre)

  return {
    replace: (chunk) => {
      transcript = ""
      pending = ""
      cursor = 0
      saved = undefined
      append(chunk)
    },
    write: append,
    setReadOnly: (next) => {
      if (readOnly === next) return
      readOnly = next
      render()
    },
    focus: () => pre.focus(),
    onInput: (fn) => {
      inputListeners.add(fn)
      return () => inputListeners.delete(fn)
    },
    onResize: (fn) => {
      measure()
      resizeListeners.add(fn)
      if (lastSize) fn(lastSize.cols, lastSize.rows)
      return () => resizeListeners.delete(fn)
    },
    dispose: () => {
      observer?.disconnect()
      pre.removeEventListener("keydown", onKeyDown)
      pre.removeEventListener("paste", onPaste)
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
 *
 * Catalog: @effect/ui Mount owns the connection. platform-browser TerminalSocket
 * speaks binary TerminalProtocol ready/ended frames, while this existing endpoint
 * uses JSON replay/lease/driver frames. Preserve that protocol with one explicit
 * reconnect per person action; input and commands are never retried or queued.
 */
export const TerminalMount = Mount.makeStream(
  "TerminalMount",
  {
    args: {
      sandboxId: Schema.String,
      attachmentId: Schema.Number,
      wsUrl: Schema.String,
      readOnly: Schema.Boolean,
      driverCommandSeq: Schema.Number,
      driverCommand: Schema.NullOr(Schema.Literals(["claim_driver", "release_driver"])),
    },
  },
  (node: HTMLDivElement, initialArgs, changes) =>
    Stream.callback<{ readonly sandboxId: string; readonly attachmentId: number; readonly event: TerminalMountEvent }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let disposed = false
          let surface: TerminalSurface | null = null
          let ws: WebSocket | null = null
          let args = initialArgs
          let generation = 0
          let lastCmdSeq = initialArgs.driverCommandSeq
          let freshLease = false
          let driver = false
          let replayed = false
          let latestSize: { cols: number; rows: number } | undefined
          let sentSize: { cols: number; rows: number } | undefined
          let surfaceAttempt = 0
          let closeSocket: (() => void) | undefined
          const cleanups: Array<() => void> = []
          const decode = Schema.decodeUnknownSync(TerminalServerMessage)

          const send = (message: TerminalClientMessage) => {
            // Delivery-unknown input and commands are never queued or replayed.
            if (replayed && freshLease && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
          }
          const resize = () => {
            if (!driver || !freshLease || !replayed || ws?.readyState !== WebSocket.OPEN || !latestSize || (latestSize.cols === sentSize?.cols && latestSize.rows === sentSize.rows)) return
            sentSize = latestSize
            send({ type: "resize", ...latestSize })
          }
          const connect = () => {
            closeSocket?.()
            const id = ++generation
            const attachment = { sandboxId: args.sandboxId, attachmentId: args.attachmentId }
            const live = () => !disposed && id === generation
            const emit = (event: TerminalMountEvent) => {
              if (live()) Queue.offerUnsafe(queue, { ...attachment, event })
            }
            freshLease = false
            driver = false
            replayed = false
            sentSize = undefined
            let pendingLease: Extract<TerminalServerMessage, { type: "lease" }> | undefined
            let handshakeTimer: ReturnType<typeof setTimeout> | undefined
            const clearHandshake = () => {
              if (handshakeTimer !== undefined) clearTimeout(handshakeTimer)
              handshakeTimer = undefined
            }
            surface?.setReadOnly(true)
            surface?.replace("")
            emit(TerminalMountEvent.Connecting())
            let socket: WebSocket
            try { socket = new WebSocket(args.wsUrl) } catch {
              emit(TerminalMountEvent.Disconnected())
              emit(TerminalMountEvent.TerminalError({ message: "Could not connect to terminal." }))
              return
            }
            ws = socket
            const onOpen = () => {
              if (!live()) return
              surface?.focus()
            }
            const onMessage = (event: MessageEvent) => {
              if (!live()) return
              let message: TerminalServerMessage
              try { message = decode(JSON.parse(String(event.data))) } catch { return }
              switch (message.type) {
                case "replay":
                  clearHandshake()
                  surface?.replace(message.data)
                  if (!replayed) {
                    replayed = true
                    emit(TerminalMountEvent.Connected())
                    if (pendingLease) {
                      surface?.setReadOnly(!driver)
                      emit(TerminalMountEvent.LeaseUpdated({ lease: pendingLease.lease, youAreDriver: pendingLease.youAreDriver, canDrive: pendingLease.canDrive }))
                      resize()
                      if (driver) surface?.focus()
                    }
                  }
                  break
                case "output": surface?.write(message.data); break
                case "lease": {
                  const wasDriver = driver
                  freshLease = true
                  driver = message.youAreDriver
                  pendingLease = message
                  if (!driver || !wasDriver) sentSize = undefined
                  surface?.setReadOnly(!replayed || !driver)
                  if (replayed) {
                    emit(TerminalMountEvent.LeaseUpdated({ lease: message.lease, youAreDriver: message.youAreDriver, canDrive: message.canDrive }))
                    resize()
                    if (driver && !wasDriver) surface?.focus()
                  }
                  break
                }
                case "commit":
                  if (message.sandboxId === attachment.sandboxId) emit(TerminalMountEvent.CommitObserved({ sandboxId: message.sandboxId, commit: message.commit }))
                  break
                case "status":
                  if (message.status === "stopping") {
                    driver = false
                    freshLease = false
                    surface?.setReadOnly(true)
                    emit(TerminalMountEvent.SessionStopping())
                    closeSocket?.()
                  } else if (message.status === "stopped") {
                    driver = false
                    freshLease = false
                    surface?.setReadOnly(true)
                    emit(TerminalMountEvent.SessionEnded({ message: message.message ?? "Terminal session ended. Reconnect to try again." }))
                    closeSocket?.()
                  }
                  break
                case "error":
                  emit(TerminalMountEvent.TerminalError({ message: message.message }))
                  if (!replayed) onClose()
                  break
              }
            }
            const onClose = (event?: CloseEvent) => {
              if (!live()) return
              freshLease = false
              driver = false
              surface?.setReadOnly(true)
              emit(event?.code === 1000 && event.reason === "Sandbox stopped"
                ? TerminalMountEvent.SessionStopped({ message: "Terminal session ended." })
                : event?.code === 1000 && event.reason === "Sandbox stopping"
                  ? TerminalMountEvent.SessionStopping()
                  : TerminalMountEvent.Disconnected())
              // Remove every listener now; even a late frame from this transport is stale.
              closeSocket?.()
            }
            const onError = () => {
              if (live()) onClose()
            }
            socket.addEventListener("open", onOpen)
            socket.addEventListener("message", onMessage)
            socket.addEventListener("close", onClose)
            socket.addEventListener("error", onError)
            closeSocket = () => {
              clearHandshake()
              socket.removeEventListener("open", onOpen)
              socket.removeEventListener("message", onMessage)
              socket.removeEventListener("close", onClose)
              socket.removeEventListener("error", onError)
              if (ws === socket) ws = null
              if (id === generation) generation++
              try { socket.close() } catch { /* Already closed. */ }
              closeSocket = undefined
            }
            handshakeTimer = setTimeout(() => {
              if (!live() || replayed) return
              emit(TerminalMountEvent.TerminalError({ message: "Terminal connection timed out. Reconnect to try again." }))
              onClose()
            }, TERMINAL_HANDSHAKE_TIMEOUT_MS)
          }

          const initialize = () => {
            const attempt = ++surfaceAttempt
            const attachment = { sandboxId: args.sandboxId, attachmentId: args.attachmentId }
            let partial: TerminalSurface | undefined
            const attemptCleanups: Array<() => void> = []
            const host = document.createElement("div")
            host.style.cssText = "width:100%;height:100%"
            node.replaceChildren(host)
            void Promise.resolve().then(() => activeSurfaceFactory(host, { readOnly: true })).then((created) => {
              if (disposed || attempt !== surfaceAttempt) { created.dispose(); host.remove(); return }
              partial = created
              surface = created
              attemptCleanups.push(created.onInput((data) => { if (driver && !args.readOnly) send({ type: "input", data }) }))
              attemptCleanups.push(created.onResize((cols, rows) => {
                if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || rows < 1) return
                latestSize = { cols: Math.min(65535, Math.trunc(cols)), rows: Math.min(65535, Math.trunc(rows)) }
                resize()
              }))
              connect()
              cleanups.push(...attemptCleanups)
              partial = undefined
            }).catch(() => {
              for (const cleanup of attemptCleanups) cleanup()
              partial?.dispose()
              if (disposed || attempt !== surfaceAttempt) return
              closeSocket?.()
              surface = null
              host.remove()
              Queue.offerUnsafe(queue, { ...attachment, event: TerminalMountEvent.Disconnected() })
              Queue.offerUnsafe(queue, { ...attachment, event: TerminalMountEvent.TerminalError({ message: "Could not open terminal. Reconnect to try again." }) })
            })
          }
          initialize()

          const changesFiber = Effect.runFork(Stream.runForEach(changes, (next) => Effect.sync(() => {
            const reattach = next.sandboxId !== args.sandboxId || next.wsUrl !== args.wsUrl || next.attachmentId !== args.attachmentId
            args = next
            if (reattach) {
              lastCmdSeq = next.driverCommandSeq
              if (surface) connect()
              else initialize()
              return
            }
            surface?.setReadOnly(!replayed || !freshLease || !driver || next.readOnly)
            if (next.driverCommandSeq > lastCmdSeq) {
              lastCmdSeq = next.driverCommandSeq
              if (next.driverCommand) send({ type: next.driverCommand })
            }
          })))
          return () => {
            disposed = true
            surfaceAttempt++
            generation++
            void Effect.runFork(Fiber.interrupt(changesFiber))
            closeSocket?.()
            for (const cleanup of cleanups) cleanup()
            surface?.dispose()
          }
        }),
        (cleanup) => Effect.sync(cleanup),
      ),
    ),
)
