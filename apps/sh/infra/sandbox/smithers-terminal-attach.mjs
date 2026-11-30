#!/usr/bin/env node
/** Private per-viewer stdio client, not a server. All daemon protocol parsing,
 * framing and replay offset reconciliation belong to the pinned official SDK.
 * The Worker owns authority and is the only sender of mode frames. */
import { ZmuxClient, PaneStreamReconciler } from "../lib/zmux-sdk/src/index.ts"

const [name, rawCols, rawRows] = process.argv.slice(2)
const cols = Number(rawCols)
const rows = Number(rawRows)
const dimension = (n, max) => Number.isSafeInteger(n) && n >= 1 && n <= max
const valid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(name ?? "")
let client
let attached
let closed = false
let write = false
let ready = false
let queuedBytes = 0
const queued = []
const reconciler = new PaneStreamReconciler()
const maxBuffered = 2 * 1024 * 1024

function emit(frame) {
  if (closed) return
  const line = JSON.stringify(frame) + "\n"
  if (process.stdout.writableLength + Buffer.byteLength(line) > maxBuffered) return finish("slow_reader")
  process.stdout.write(line)
}
function output(bytes) {
  for (let at = 0; at < bytes.length && !closed; at += 64 * 1024) {
    emit({ type: "output", data: Buffer.from(bytes.subarray(at, at + 64 * 1024)).toString("base64") })
  }
}
function finish(code) {
  if (closed) return
  closed = true
  // One fixed diagnostic frame bypasses the data-buffer guard. Calling emit
  // here would recurse and silently lose slow_reader precisely when needed.
  process.stdout.write(JSON.stringify(code ? { type: "error", code } : { type: "ended" }) + "\n")
  process.stdout.end()
  client?.close()
  process.stdin.destroy()
  process.exitCode = code ? 1 : 0
  // A permanently stalled provider must not retain this already-detached
  // client indefinitely. The native shell belongs to zmuxd and stays alive.
  const closeDeadline = setTimeout(() => process.stdout.destroy(), 1000)
  closeDeadline.unref()
}
function notification(event) {
  if (closed) return
  if (!ready) {
    queuedBytes += JSON.stringify(event).length
    if (queuedBytes > maxBuffered) return finish("initial_output_overflow")
    queued.push(event)
    return
  }
  const p = event.params
  if (event.method === "pane_output") output(reconciler.applyOutput(p))
  else if (event.method === "pane_output_dropped" && p.pane_id === attached.paneId) finish("output_gap")
  else if (event.method === "session_exited" && p.session_id === attached.paneId) finish()
  else if (event.method === "pane_respawned" && p.pane_id === attached.paneId) finish("session_replaced")
}
async function control(frame) {
  if (!frame || typeof frame !== "object") throw new Error("invalid_frame")
  if (frame.type === "mode" && typeof frame.write === "boolean") {
    await client.setClientMode({ clientId: attached.clientId, readOnly: !frame.write, resizePolicy: "none" })
    write = frame.write
  } else if (frame.type === "input" && typeof frame.data === "string" && frame.data.length <= 90 * 1024) {
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(frame.data))
      throw new Error("invalid_frame")
    if (write) await client.send({ sessionId: attached.paneId, dataBase64: frame.data })
  } else if (frame.type === "resize" && dimension(frame.cols, 1000) && dimension(frame.rows, 500)) {
    if (write) await client.resizeSession({ sessionId: attached.paneId, cols: frame.cols, rows: frame.rows })
  } else throw new Error("invalid_frame")
}
async function main() {
  if (!valid || !dimension(cols, 1000) || !dimension(rows, 500)) return finish("invalid_arguments")
  client = await ZmuxClient.connect({
    spawnDaemon: false,
    maxFrameBytes: maxBuffered,
    defaultRequestTimeoutMs: 10000,
  })
  client.onClose(() => {
    if (!closed) finish("daemon_disconnected")
  })
  // Install before attach; SDK reconciliation also handles live bytes arriving
  // between the attach response and readiness without losing or duplicating them.
  client.onNotification(notification)
  attached = await client.attach({
    paneId: name,
    cols,
    rows,
    readOnly: true,
    resizePolicy: "none",
    replayMode: "vt",
  })
  emit({ type: "ready", exited: attached.exited })
  output(reconciler.applyAttach(attached).bytes)
  ready = true
  for (const event of queued) notification(event)
  queued.length = 0
  if (attached.exited) return finish()
  let buffer = Buffer.alloc(0)
  for await (const chunk of process.stdin) {
    if (closed) break
    buffer = Buffer.concat([buffer, chunk])
    let newline
    while ((newline = buffer.indexOf(10)) !== -1) {
      if (newline > 128 * 1024) return finish("input_overflow")
      const line = buffer.subarray(0, newline)
      buffer = buffer.subarray(newline + 1)
      await control(JSON.parse(line.toString("utf8")))
      if (closed) return
    }
    if (buffer.length > 128 * 1024) return finish("input_overflow")
  }
  finish()
}
process.on("SIGTERM", () => finish())
process.on("SIGINT", () => finish())
process.stdout.on("error", () => {
  client?.close()
  process.stdin.destroy()
  process.exitCode = 1
})
main().catch(() => finish("terminal_transport_failed"))
