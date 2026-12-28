import { Effect } from "effect"
import * as Fs from "node:fs/promises"
import * as Http from "node:http"
import * as Net from "node:net"
import * as Os from "node:os"
import * as Path from "node:path"
import { describe, expect, it } from "vitest"
import * as DestinationProxy from "../src/DestinationProxy.ts"

const token = "test-token"
const authorization = "Basic " + Buffer.from("broker:" + token).toString("base64")

const withBroker = async (
  destinations: ReadonlyArray<string>,
  use: (socket: string) => Promise<void>
): Promise<void> => {
  const directory = await Fs.mkdtemp(Path.join(Os.tmpdir(), "egress-"))
  const socket = Path.join(directory, "p.sock")
  try {
    await Effect.runPromise(Effect.scoped(Effect.andThen(
      DestinationProxy.open(socket, destinations, token),
      Effect.promise(() => use(socket))
    )))
  } finally {
    await Fs.rm(directory, { recursive: true, force: true })
  }
}

const withUpstream = async (server: Net.Server, use: (authority: string) => Promise<void>): Promise<void> => {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  try {
    await use(`127.0.0.1:${(server.address() as Net.AddressInfo).port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

interface Reply {
  readonly status: number | undefined
  readonly challenge: string | undefined
  readonly body: string
}

const send = (socket: string, url: string, options: Http.RequestOptions = {}, body = ""): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const request = Http.request({ agent: false, ...options, socketPath: socket, path: url }, (response) => {
      let text = ""
      response.setEncoding("utf8")
      response.on("data", (chunk: string) => {
        text += chunk
      })
      response.once("error", reject)
      response.once("end", () =>
        resolve({
          status: response.statusCode,
          challenge: response.headers["proxy-authenticate"],
          body: text
        }))
    })
    request.on("error", reject)
    request.end(body)
  })

const connect = (socket: string, authority: string, headers: Http.OutgoingHttpHeaders = {}): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const request = Http.request({ agent: false, socketPath: socket, method: "CONNECT", path: authority, headers })
    request.on("error", reject)
    request.once("connect", (response, client) => {
      client.destroy()
      resolve({ status: response.statusCode, challenge: response.headers["proxy-authenticate"], body: "" })
    })
    request.end()
  })

describe.skipIf(process.platform === "win32")("DestinationProxy responses", () => {
  it("challenges an unauthenticated HTTP request, then serves the retry", async () => {
    const server = Http.createServer((_request, response) => {
      response.end("reached")
    })
    await withUpstream(server, (authority) =>
      withBroker([authority], async (socket) => {
        const url = `http://${authority}/`
        const refused = await send(socket, url)
        expect(refused.status).toBe(407)
        expect(refused.challenge).toMatch(/^Basic realm="[^"]+"$/)
        const served = await send(socket, url, { headers: { "proxy-authorization": authorization } })
        expect(served.status).toBe(200)
        expect(served.body).toBe("reached")
      }))
  })

  it("challenges an unauthenticated CONNECT, then opens the retried tunnel", async () => {
    const server = Net.createServer((peer) => {
      peer.on("error", () => peer.destroy())
      peer.resume()
    })
    await withUpstream(server, (authority) =>
      withBroker([authority], async (socket) => {
        const refused = await connect(socket, authority)
        expect(refused.status).toBe(407)
        expect(refused.challenge).toMatch(/^Basic realm="[^"]+"$/)
        const opened = await connect(socket, authority, { "proxy-authorization": authorization })
        expect(opened.status).toBe(200)
      }))
  })

  it("destroys the response when the upstream fails after its headers", async () => {
    let peer: Net.Socket | undefined
    const server = Net.createServer((accepted) => {
      peer = accepted
      accepted.on("error", () => accepted.destroy())
      accepted.once("data", () => accepted.write("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\npart"))
    })
    await withUpstream(server, (authority) =>
      withBroker([authority], async (socket) => {
        const complete = await new Promise<boolean>((resolve, reject) => {
          const request = Http.request({
            agent: false,
            socketPath: socket,
            path: `http://${authority}/`,
            headers: { "proxy-authorization": authorization }
          }, (response) => {
            response.on("error", () => response.destroy())
            response.once("close", () => resolve(response.complete))
            response.resume()
            peer?.resetAndDestroy()
          })
          request.on("error", reject)
          request.end()
        })
        expect(complete).toBe(false)
      }))
  })
})
