/**
 * The loopback address an MCP sign-in's browser returns to.
 * @since 1.0.0
 */

import { timingSafeEqual } from "node:crypto"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import * as CliError from "../CliError.ts"

const safeEqual = (a: string, b: string): boolean => {
  const ba = Buffer.from(a, "utf8")
  const bb = Buffer.from(b, "utf8")
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

const page = (heading: string, text: string) =>
  `<!doctype html><html><body><h2>${heading}</h2><p>${text}</p></body></html>`

/**
 * A listener for one sign-in: its redirect URI, the authorization code it was sent, and its end.
 *
 * @category mcp
 * @since 1.0.0
 */
export interface McpCallback {
  readonly redirectUri: string
  /** Settles once: with the code, or with why there is none. */
  readonly code: Promise<string>
  readonly close: () => Promise<void>
}

/**
 * Listens on `127.0.0.1` for the redirect that carries `state`. Any other request, from a web page or another local
 * process, is refused and leaves the sign-in waiting: only the authorization server was sent the state.
 *
 * @category mcp
 * @since 1.0.0
 */
export const listenForCallback = async (state: string, timeoutMs: number): Promise<McpCallback> => {
  const { promise: code, reject, resolve } = Promise.withResolvers<string>()
  // A sign-in can end before its code is awaited; the awaiting side still sees the rejection.
  code.catch(() => {})
  let settled = false
  let loopback = ""
  const server = createServer((request, response) => {
    const answer = (status: number, body: string, type = "text/plain") =>
      response.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" }).end(body)
    // A DNS-rebinding page reaches this port under its own Host.
    if (`http://${request.headers.host}` !== loopback) return answer(403, "Forbidden")
    const url = URL.parse(request.url ?? "/", loopback)
    if (url?.pathname !== "/callback") return answer(404, "Not found")
    if (!safeEqual(url.searchParams.get("state") ?? "", state)) {
      return answer(400, "This request does not belong to the sign-in in progress.")
    }
    if (settled) return answer(400, "Authorization already handled.")
    settled = true
    const refused = url.searchParams.get("error")
    const value = url.searchParams.get("code")
    if (refused) {
      answer(400, page("Authorization denied", "You can close this tab."), "text/html")
      return reject(
        new CliError.Refused({
          fault: "user",
          code: "mcp_oauth_denied",
          message: `Authorization failed (${refused.replace(/[^\x20-\x7e]/g, "").slice(0, 200)})`
        })
      )
    }
    if (!value) {
      answer(400, "Missing authorization code.")
      return reject(
        new CliError.Refused({
          fault: "user",
          code: "mcp_oauth_invalid",
          message: "Callback did not include an authorization code"
        })
      )
    }
    answer(
      200,
      page("Connected to Smithers", "You can close this tab and return to your terminal."),
      "text/html"
    )
    resolve(value)
  })
  await new Promise<void>((done, failed) => {
    server.once("error", failed)
    server.listen(0, "127.0.0.1", () => done())
  })
  loopback = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const timer = setTimeout(() => {
    if (settled) return
    settled = true
    reject(
      new CliError.Refused({
        fault: "user",
        code: "mcp_oauth_timeout",
        message: "Timed out waiting for browser authorization"
      })
    )
  }, timeoutMs)
  return {
    redirectUri: `${loopback}/callback`,
    code,
    close: async () => {
      clearTimeout(timer)
      // The browser's last answer goes out before its kept-alive connection is closed.
      const closed = new Promise<void>((done) => server.close(() => done()))
      server.closeIdleConnections()
      setTimeout(() => server.closeAllConnections(), 1_000).unref()
      await closed
    }
  }
}
