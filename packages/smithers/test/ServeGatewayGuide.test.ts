/** `docs/guides/serve-the-workspace-gateway.md` against a real `smthrs serve` on a free port. */
import { createHash } from "node:crypto"
import { existsSync, readFileSync, statSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import * as Serve from "../src/Serve.ts"
import { packageVersion } from "../src/Version.ts"
import { freePort } from "./support/bin.ts"
import { atTerminal, eventually, makeProject, readPage, stop } from "./support/guide.ts"

const guide = readPage("guides/serve-the-workspace-gateway.md")
const loopback = guide.section("## Serve on loopback")
const bind = guide.section("## The bind rule")
const banner = loopback.blocks("text")[0]!.replace("<64 hex characters>", "").trimEnd().split("\n")
const [noListen, noToken] = bind.blocks("text")[0]!.trimEnd().split("\n")

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo()
})
const project = (environment?: Record<string, string>) => {
  const made = makeProject(environment)
  cleanup.push(made.remove)
  return made
}

/** What a person at a terminal is shown. */
const person = { SMITHERS_AUDIENCE: "human" }

/** The session token line. */
const session = /approval token {2}([0-9a-f]{64})\n/

/** Starts the server and waits until it answers its health route. */
const serve = async (made: ReturnType<typeof makeProject>, options = "", verb = "serve") => {
  const port = await freePort()
  const child = made.start(`exec smthrs ${verb} --port ${port} ${options}`)
  cleanup.push(() => stop(child))
  const printed = { stdout: "", stderr: "" }
  child.stdout!.setEncoding("utf8").on("data", (text: string) => (printed.stdout += text))
  child.stderr!.setEncoding("utf8").on("data", (text: string) => (printed.stderr += text))
  const origin = `http://127.0.0.1:${port}`
  const health = await eventually(`${verb} on ${port}`, async () => {
    if (child.exitCode !== null) throw new Error(`${verb} exited ${child.exitCode}: ${printed.stderr}`)
    const response = await fetch(`${origin}/health`).catch(() => undefined)
    return response?.ok ? await response.json() as Record<string, string> : undefined
  })
  return { child, port, origin, printed, health, all: () => `${printed.stdout}${printed.stderr}` }
}

/** The status a request gets with its own Host and Origin headers, which `fetch` does not allow. */
const statusOf = (port: number, path: string, headers: Record<string, string>) =>
  new Promise<number>((resolve, reject) => {
    request({ host: "127.0.0.1", port, path, method: "POST", headers }, (response) => {
      response.resume().on("end", () => resolve(response.statusCode!))
    }).on("error", reject).end("{}")
  })

describe("serve the workspace gateway", () => {
  it("prints the documented banner, mounts every route in it, and admits only loopback callers", async () => {
    const made = project(person)
    const { all, health, origin, port } = await serve(made)
    // The token is the last thing written.
    await eventually("the session token", () => session.exec(all()) === null ? undefined : true)
    for (const line of banner) expect(all()).toContain(line.replaceAll("3000", String(port)))

    const routes = banner.flatMap((line) => /^ {2}(\/\S+)/.exec(line)?.[1] ?? [])
    expect(routes).toEqual(Serve.mounts.map((mount) => mount.path))
    // Some routes answer only GET and others only POST.
    const answers = async (route: string) => [
      (await fetch(`${origin}${route}`)).status,
      await statusOf(port, route, { "content-type": "application/json", host: `127.0.0.1:${port}` })
    ]
    for (const route of routes) expect(await answers(route), route).not.toEqual([404, 404])
    expect(await answers("/no-such-route")).toEqual([404, 404])

    expect(health).toEqual({
      workspaceHash: createHash("sha256").update(made.root).digest("hex").slice(0, 16),
      gatewayId: expect.stringMatching(/^cli-\d+$/),
      protocolVersion: "1",
      version: packageVersion
    })
    expect(Object.keys(health)).toEqual(
      Object.keys(JSON.parse(guide.section("## Identifying a gateway").blocks("json")[0]!))
    )
    expect(JSON.stringify(health)).not.toContain(made.root)

    const [foreignHost, foreignOrigin] = [...loopback.text.matchAll(/serve answers\s+(\d{3})/g)].map((code) =>
      Number(code[1])
    )
    expect([foreignHost, foreignOrigin]).toEqual([421, 403])
    const type = { "content-type": "application/json" }
    const own = await statusOf(port, "/rpc", { ...type, host: `127.0.0.1:${port}` })
    expect([401, 403, 404]).not.toContain(own)
    expect(await statusOf(port, "/rpc", { ...type, host: "rebound.example" })).toBe(foreignHost)
    expect(await statusOf(port, "/rpc", { ...type, host: `127.0.0.1:${port}`, origin: "https://evil.example" })).toBe(
      foreignOrigin
    )
    const from = (name: string, page: number) =>
      statusOf(port, "/rpc", { ...type, host: `${name}:${port}`, origin: `http://${name}:${page}` })
    for (const name of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(await from(name, port), name).toBe(own)
      expect(await from(name, 5173), `${name} on another port`).toBe(foreignOrigin)
    }

    const remote = await made.bash(loopback.blocks("bash")[1]!.replace("3000", String(port)))
    expect(remote.status, remote.stderr).toBe(0)
  }, 240_000)

  it("answers to the gateway alias", async () => {
    const { all } = await serve(project(person), "", "gateway")
    await eventually("the banner", () => all().includes("listening on") ? true : undefined)
  }, 120_000)

  it("prints the session token for a person, and otherwise writes it only to the private file", async () => {
    // The banner follows the token file, so a whole client command runs before its absence is checked.
    const answered = async (made: ReturnType<typeof makeProject>, origin: string) =>
      expect((await made.bash(`smthrs --remote ${origin} ps`)).status).toBe(0)
    const loud = await serve(project(), "--audience human")
    const token = await eventually("the session token", () => session.exec(loud.printed.stderr)?.[1])
    expect(loud.printed.stdout).not.toContain(token)

    const service = project()
    const unseen = join(service.home, "service.token")
    const piped = await serve(service, `--operator-token-file ${unseen}`)
    await eventually("the token file", () => existsSync(unseen) ? true : undefined)
    await answered(service, piped.origin)
    expect(piped.all()).not.toMatch(/listening on|approval token/)
    const plain = project()
    const bare = await serve(plain)
    await answered(plain, bare.origin)
    expect(bare.all()).not.toMatch(/listening on|approval token/)

    const made = project()
    const path = join(made.home, "operator.token")
    const options = /--operator-token-file \S+/.exec(bind.blocks("bash")[0]!)![0].replace(/\S+$/, path)
    const quiet = await serve(made, `--quiet ${options}`)
    const written = await eventually(
      "the token file",
      () => existsSync(path) ? readFileSync(path, "utf8").trim() : undefined
    )
    expect(written.length).toBeGreaterThanOrEqual(32)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    await answered(made, quiet.origin)
    expect(quiet.all()).not.toContain(written)
    expect(quiet.all()).not.toContain("listening on")
  }, 240_000)

  it("refuses a public bind without --listen, and without a token, in the documented words", async () => {
    const made = project()
    const port = await freePort()
    const closed = await made.bash(`smthrs serve --host 0.0.0.0 --port ${port}`)
    expect(closed.status).not.toBe(0)
    expect(`${closed.stdout}${closed.stderr}`).toContain(noListen)
    const open = await made.bash(bind.blocks("bash")[1]!.replace("3000", String(port)))
    expect(open.status).not.toBe(0)
    expect(`${open.stdout}${open.stderr}`).toContain(noToken)
    expect(Serve.loopbackHosts).toEqual(["127.0.0.1", "::1", "localhost"])
  }, 120_000)

  it("mints the documented scoped tokens, which read runs through a credentialed gateway", async () => {
    const secret = "gateway-credential-for-the-guide-test"
    const made = project({ SMITHERS_TOKEN: secret })
    const { origin } = await serve(made)
    const commands = guide.section("## Hand out less than the token").blocks("bash")[0]!.trimEnd().split("\n").slice(1)
    expect(commands).toHaveLength(2)
    for (const command of commands) {
      const minted = await made.bash(`${command} --json`)
      expect(minted.status, minted.stderr).toBe(0)
      expect(JSON.parse(minted.stdout).token).toMatch(/^\S{32,}$/)
      expect(minted.stdout).not.toContain(secret)
    }
    expect(await atTerminal(commands[0]!, { SMITHERS_TOKEN: secret })).toMatch(/^(?:token mint\n)?\S{32,}\n$/)
    const document = JSON.parse((await made.bash(`${commands[0]} --json`)).stdout)
    expect(document).toMatchObject({ token: expect.any(String), procedures: expect.any(Array) })
    expect(JSON.stringify(document)).toMatch(/expires/i)

    const list = (token: string) => made.bash(`smthrs --remote ${origin} ps`, { SMITHERS_TOKEN: token })
    expect((await list(document.token)).status).toBe(0)
    expect((await list(`${document.token}x`)).status).not.toBe(0)
    const ttl = await made.bash("smthrs token mint --scope read:runs --ttl never")
    expect(ttl.status).not.toBe(0)
    const scope = await made.bash("smthrs token mint --scope delete:runs --ttl 1h")
    expect(scope.status).not.toBe(0)
  }, 240_000)

  it.each(["status", "stop"])(
    "refuses the removed gateway %s with the replacement and the migration page",
    async (name) => {
      const removed = await project().bash(`smthrs gateway ${name}`)
      expect(removed.status).toBe(1)
      expect(`${removed.stdout}${removed.stderr}`).toMatch(
        /use `smthrs serve`.*https:\/\/smithers\.sh\/migration\/\S+#\w/s
      )
    },
    60_000
  )
})
