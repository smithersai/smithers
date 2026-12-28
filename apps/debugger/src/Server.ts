/**
 * The loopback HTTP listener: MCP and every command through the catalog, and
 * the UI's files while the UI is on. It binds 127.0.0.1 only, refuses a
 * request whose Host or Origin is not this listener, and runs a command only
 * for a caller that holds the data directory's token: loopback is open to
 * every account and sandbox on the machine, and a command can run code.
 */
import { createHash, timingSafeEqual } from "node:crypto"
import * as fs from "node:fs"
import * as http from "node:http"
import * as path from "node:path"
import type { Cli } from "./Catalog.ts"

export interface Options {
  readonly port: number
  readonly cli: Cli
  /** What a caller sends as `Authorization: Bearer <token>`. */
  readonly token: string
  /** Resolves when commands may run. Requests that arrive earlier wait. */
  readonly ready?: Promise<void>
  /** The data directory this listener serves, so a second process can tell which debugger it found. */
  readonly dataDir: string
  /** The directory of the built UI, or `undefined` while the UI is off. */
  readonly ui: () => string | undefined
}

/** The largest request body: far past a script's 64 KB and any input worth typing. */
export const maximumBodyBytes = 1024 * 1024

/** How long `close` lets an open request finish before it ends the connection. */
const graceMs = 1000

export interface Server {
  readonly url: string
  readonly close: () => Promise<void>
}

const types: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json",
  ".svg": "image/svg+xml"
}

/** The page loads only its own files and calls only this listener. The theme is one inline style element. */
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

const digest = (text: string): Buffer => createHash("sha256").update(text).digest()

/** The whole body, or `undefined` past the limit. The rest is read and dropped, so the caller gets its answer. */
const bodyOf = async (request: http.IncomingMessage): Promise<Buffer | undefined> => {
  let chunks: Array<Buffer> = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += (chunk as Buffer).length
    if (bytes > maximumBodyBytes) chunks = []
    else chunks.push(chunk as Buffer)
  }
  return bytes > maximumBodyBytes ? undefined : Buffer.concat(chunks)
}

const refuse = (response: http.ServerResponse, status: number, code: string, message: string, headers: http.OutgoingHttpHeaders = {}): void => {
  response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify({ ok: false, error: { code, message } }))
}

const loopback = (host: string | undefined, port: number): boolean =>
  host === `127.0.0.1:${port}` || host === `localhost:${port}`

export const listen = (options: Options): Promise<Server> =>
  new Promise((resolve, reject) => {
    const expected = digest(`Bearer ${options.token}`)
    const server = http.createServer((request, response) => {
      void (async () => {
        const origin = request.headers.origin
        if (!loopback(request.headers.host, options.port) || (origin !== undefined && !loopback(origin.replace(/^https?:\/\//, ""), options.port))) {
          refuse(response, 403, "forbidden", "Loopback only")
          return
        }
        const url = new URL(request.url ?? "/", `http://127.0.0.1:${options.port}`)
        if (request.method === "GET" && url.pathname === "/health") {
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, name: "smithers-debugger", ui: options.ui() !== undefined, dataDir: options.dataDir }))
          return
        }
        await options.ready
        const ui = options.ui()
        // The page is public code and holds no record, so it needs no token. The commands it calls do.
        if (request.method === "GET" && (url.pathname === "/" || url.pathname.startsWith("/assets/"))) {
          if (ui === undefined) {
            refuse(response, 404, "ui_off", "The UI is off. Turn it on with: ui set --enabled true")
            return
          }
          const uiRoot = path.resolve(ui)
          const relative = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "")
          const file = path.resolve(uiRoot, relative)
          if (!file.startsWith(uiRoot + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            response.writeHead(404).end()
            return
          }
          const realRoot = fs.realpathSync(uiRoot)
          const realFile = fs.realpathSync(file)
          if (!realFile.startsWith(realRoot + path.sep)) {
            response.writeHead(404).end()
            return
          }
          response.writeHead(200, { "content-type": types[path.extname(realFile)] ?? "application/octet-stream", "cache-control": "no-store", "content-security-policy": csp, "x-content-type-options": "nosniff" }).end(fs.readFileSync(realFile))
          return
        }
        if (!timingSafeEqual(digest(request.headers.authorization ?? ""), expected)) {
          refuse(response, 401, "unauthorized", `Send "Authorization: Bearer <token>". The token is in the file "token" in the data directory`)
          return
        }
        // A command changes state, so it is never reachable by a link, an image or a form: only a JSON
        // POST runs one. A page on another site cannot send that without a preflight this listener
        // never grants. Discovery documents stay readable with GET.
        const discovery = request.method === "GET" && (url.pathname === "/openapi.json" || url.pathname.startsWith("/.well-known/"))
        const json = (request.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase() === "application/json"
        const site = request.headers["sec-fetch-site"]
        if (!discovery && (request.method !== "POST" || !json || (site !== undefined && site !== "same-origin" && site !== "none"))) {
          refuse(response, 405, "method_not_allowed", "Commands are JSON POST requests", { allow: "POST" })
          return
        }
        const body = await bodyOf(request)
        if (body === undefined) {
          refuse(response, 413, "too_large", "A request is at most 1 MB")
          return
        }
        const headers = new Headers()
        for (const [key, value] of Object.entries(request.headers)) if (typeof value === "string") headers.set(key, value)
        const abort = new AbortController()
        response.on("close", () => response.writableFinished || abort.abort())
        const answer = await options.cli.fetch(
          new Request(url, {
            method: request.method ?? "GET",
            headers,
            signal: abort.signal,
            ...(body.length > 0 ? { body: new Uint8Array(body) } : {})
          })
        )
        response.writeHead(answer.status, Object.fromEntries(answer.headers))
        response.end(Buffer.from(await answer.arrayBuffer()))
      })().catch(() => {
        if (!response.headersSent) response.writeHead(500, { "content-type": "application/json" })
        response.end(JSON.stringify({ ok: false, error: { code: "internal", message: "The request failed" } }))
      })
    })
    server.once("error", reject)
    server.listen(options.port, "127.0.0.1", () => {
      server.off("error", reject)
      resolve({
        url: `http://127.0.0.1:${options.port}`,
        close: () =>
          new Promise((done) => {
            server.close(() => done())
            // A call can hold its answer for most of a minute; leaving does not wait for it.
            setTimeout(() => server.closeAllConnections(), graceMs).unref()
          })
      })
    })
  })
