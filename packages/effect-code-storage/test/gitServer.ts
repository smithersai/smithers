import { Effect } from "effect"
import { FetchHttpClient, HttpServerRequest, HttpServerResponse } from "effect/http"
import { execFile, spawn } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { GitProxy } from "../src/index.ts"

const execute = promisify(execFile)

/** One request the guest's git made through the proxy, and the bytes it got back. */
interface Exchange {
  readonly method: string
  readonly encoding: string | undefined
  /** Whether git streamed the request, which it does past its `http.postBuffer`. */
  readonly chunked: boolean
  readonly status: number
  readonly bytes: number
}

/**
 * A guest's own `git`, through the proxy scoped to `main`, to a real `git upload-pack` on a real repository. `host` is
 * what the proxy's host does: the options it passes, and anything that happens before a pack request is answered.
 */
export const withGitServer = async (
  host: { readonly options?: GitProxy.UploadPackOptions; readonly beforePack?: () => Promise<void> },
  use: (server: {
    readonly root: string
    readonly repository: string
    /** The guest's remote. */
    readonly remote: string
    readonly exchanges: Array<Exchange>
    readonly git: (cwd: string, ...args: Array<string>) => Promise<string>
    /** Adds `count` commits to `main`, the first one also writing `file`, and answers the new tip. */
    readonly commit: (count: number, file?: Uint8Array) => Promise<string>
  }) => Promise<void>
) => {
  const root = await mkdtemp(join(tmpdir(), "git-proxy-"))
  const repository = join(root, "remote")
  // Detached Git maintenance can still write guest/.git/info while cleanup
  // removes it. Keep the fixture's commits and fetch free of background work.
  const git = async (cwd: string, ...args: Array<string>) =>
    (await execute("git", ["-c", "maintenance.auto=false", ...args], { cwd })).stdout.trim()
  const pipe = (args: Array<string>, input: Uint8Array, env: Record<string, string> = {}) =>
    new Promise<Buffer>((resolve, reject) => {
      const child = spawn("git", args, { env: { ...process.env, ...env } })
      const output: Array<Buffer> = []
      let errors = ""
      child.stdout.on("data", (chunk: Buffer) => output.push(chunk))
      child.stderr.on("data", (chunk: Buffer) => {
        errors += String(chunk)
      })
      child.on("error", reject)
      child.on("close", (code) => code === 0 ? resolve(Buffer.concat(output)) : reject(new Error(errors)))
      child.stdin.end(input)
    })

  let commits = 0
  const commit = async (count: number, file?: Uint8Array) => {
    const parts: Array<Uint8Array | string> = []
    for (let index = 0; index < count; index++) {
      const message = `commit ${commits}`
      parts.push(
        "commit refs/heads/main\n",
        `committer test <test@example.com> ${1_700_000_000 + commits} +0000\n`,
        `data ${message.length}\n${message}\n`,
        index === 0 && commits > 0 ? "from refs/heads/main^0\n" : "",
        ...(index === 0 && file !== undefined ? [`M 100644 inline file\ndata ${file.length}\n`, file, "\n"] : [])
      )
      commits++
    }
    const input = Buffer.concat(parts.map((part) => typeof part === "string" ? Buffer.from(part) : part))
    await pipe(["-C", repository, "fast-import", "--quiet"], input)
    return git(repository, "rev-parse", "refs/heads/main")
  }

  const exchanges: Array<Exchange> = []
  const failures: Array<unknown> = []
  const server = createServer(async (req, res) => {
    try {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = Buffer.concat(chunks)
      const discovery = req.method === "GET"
      if (req.url!.startsWith("/upstream")) {
        const args = ["upload-pack", "--stateless-rpc", ...(discovery ? ["--advertise-refs"] : []), repository]
        const answer = await pipe(args, body, { GIT_PROTOCOL: String(req.headers["git-protocol"] ?? "") })
        res.writeHead(200, {
          "content-type": `application/x-git-upload-pack-${discovery ? "advertisement" : "result"}`
        })
        res.end(discovery ? Buffer.concat([Buffer.from("001e# service=git-upload-pack\n0000"), answer]) : answer)
        return
      }
      if (!discovery) await host.beforePack?.()
      const request = new Request(`${origin}${req.url}`, {
        method: req.method!,
        headers: req.headers as Record<string, string>,
        ...(discovery ? {} : { body })
      })
      const { response, context } = await Effect.runPromise(
        Effect.all({
          response: GitProxy.uploadPack(
            HttpServerRequest.fromWeb(request),
            { url: `${origin}/upstream` },
            "main",
            host.options
          ),
          context: Effect.context<never>()
        }).pipe(Effect.provide(FetchHttpClient.layer))
      )
      const web = HttpServerResponse.toWeb(response, { context })
      const answer = Buffer.from(await web.arrayBuffer())
      exchanges.push({
        method: req.method!,
        encoding: req.headers["content-encoding"],
        chunked: req.headers["transfer-encoding"] === "chunked",
        status: web.status,
        bytes: answer.length
      })
      res.writeHead(web.status, Object.fromEntries(web.headers))
      res.end(answer)
    } catch (error) {
      failures.push(error)
      res.writeHead(500)
      res.end()
    }
  })
  let origin = ""
  try {
    await git(root, "init", "-q", "--bare", "-b", "main", repository)
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    await use({ root, repository, remote: `${origin}/proxy`, exchanges, git, commit })
    if (failures.length > 0) throw new AggregateError(failures, "The git server failed")
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await rm(root, { recursive: true, force: true })
  }
}
