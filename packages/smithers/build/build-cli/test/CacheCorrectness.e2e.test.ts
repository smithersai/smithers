/**
 * A reused outcome is the outcome a fresh run gives.
 *
 * Every case drives the real `smthrs` CLI against one loopback cache service. At each step the same source runs
 * three ways, each in a workspace and cache directory of its own: a client that publishes, an authorized client
 * that may reuse, and a control started with `--no-cache` whose answer nothing stored can touch. The verdicts and
 * the bytes of every output must agree, and the counts say which targets were reused, so a pass by accident of
 * running everything again fails too.
 *
 * The inputs change one at a time, the service refuses a revoked credential, loses and corrupts what it holds, and
 * goes away and comes back with what it had stored.
 */
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"

const smthrsBin = fileURLToPath(new URL("../../../bin/smithers.mjs", import.meta.url))
const targetsPackage = fileURLToPath(new URL("../../targets", import.meta.url))

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const temporary = (name: string): string => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), `smthrs-correct-${name}-`)))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

const write = (root: string, name: string, text: string): void => {
  mkdirSync(dirname(join(root, name)), { recursive: true })
  writeFileSync(join(root, name), text)
}

const body = async (request: IncomingMessage): Promise<Buffer> => {
  const chunks: Array<Buffer> = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

/**
 * The `/ac` and `/cas` routes over files, so what it stored outlives a restart, with credentials that can be
 * revoked while clients hold them.
 */
const cacheService = () => {
  const store = temporary("store")
  mkdirSync(join(store, "ac"))
  mkdirSync(join(store, "cas"))
  const readers = new Set<string>()
  const writers = new Set<string>()
  /** Each answered request: what was asked, and the status. */
  const log: Array<{ readonly method: string; readonly path: string; readonly status: number }> = []
  let server: Server | undefined
  let port = 0
  const start = async () => {
    server = createServer(async (request, response) => {
      const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname
      const method = request.method ?? "GET"
      const sent = await body(request)
      const reply = (status: number, answer?: string | Buffer) => {
        log.push({ method, path, status })
        response.writeHead(status).end(answer)
      }
      const token = request.headers.authorization?.replace(/^Bearer /, "") ?? ""
      if (!readers.has(token) && !writers.has(token)) return reply(401)
      if (method === "PUT" && !writers.has(token)) return reply(403)
      if (path === "/cas/findMissing") {
        const { digests } = JSON.parse(sent.toString("utf8")) as { readonly digests: ReadonlyArray<string> }
        return reply(200, JSON.stringify({ missing: digests.filter((name) => !existsSync(join(store, "cas", name))) }))
      }
      const [, kind, name] = /^\/(ac|cas)\/(.+)$/.exec(path) ?? []
      if (kind === undefined || name === undefined) return reply(404)
      const file = join(store, kind, encodeURIComponent(decodeURIComponent(name)))
      if (method === "PUT") {
        writeFileSync(file, sent)
        return reply(201)
      }
      return existsSync(file) ? reply(200, readFileSync(file)) : reply(404)
    })
    await new Promise<void>((resolve) => server!.listen(port, "127.0.0.1", resolve))
    port = (server.address() as AddressInfo).port
  }
  const stop = async () => {
    const running = server
    server = undefined
    if (running === undefined) return
    running.closeAllConnections()
    await new Promise<void>((resolve) => running.close(() => resolve()))
  }
  cleanups.push(stop)
  const files = (kind: "ac" | "cas") => readdirSync(join(store, kind)).sort()
  return { readers, writers, log, start, stop, files, store, url: () => `http://127.0.0.1:${port}` }
}

type Service = ReturnType<typeof cacheService>

/** The source every client starts from: a chain of generated output, build and test, and one target beside it. */
const source: Readonly<Record<string, string>> = {
  "WORKSPACE.ts": `import { Smithers as S } from "@smthrs/targets"
export const Workspace = S.Workspace("cache-correctness", {
  repository: "git+https://example.invalid/cache-correctness.git",
  cache: S.Cache({
    directory: ".flows",
    outside: true,
    remote: S.RemoteCache.make({
      endpoint: "https://cache.example.invalid",
      read: S.Secret("SMITHERS_CACHE_READ_TOKEN"),
      write: S.Secret("SMITHERS_CACHE_WRITE_TOKEN")
    })
  }),
  host: S.Host({ bins: ["node", "sh"] })
})
`,
  "PACKAGE.ts": `import { Smithers as S } from "@smthrs/targets"
const generated = S.Shell.Build({
  shell: "node scripts/generate.mjs",
  data: [S.file("scripts/generate.mjs"), S.file("schema.json")],
  outFiles: ["gen/schema.txt"]
})
const build = S.Shell.Build({
  shell: "node scripts/build.mjs",
  data: [generated, S.file("scripts/build.mjs"), S.file("src/input.txt"), S.file("build.config.json"), S.file("lock.json")],
  inheritEnv: ["BUILD_FLAVOR"],
  outFiles: ["dist/bundle.txt", "dist/large.bin"]
})
const test = S.Shell.Test({
  shell: "node scripts/test.mjs",
  data: [build, S.file("scripts/test.mjs"), S.file("expected.txt")]
})
const beside = S.Shell.Build({
  shell: "node scripts/beside.mjs",
  data: [S.file("scripts/beside.mjs"), S.file("beside.txt")],
  outFiles: ["dist/beside.txt"]
})
export const Package = S.Package({ targets: { generated, build, test, beside } })
`,
  "scripts/generate.mjs": `import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
mkdirSync("gen", { recursive: true })
// The spacing of the schema does not reach the output.
writeFileSync("gen/schema.txt", Object.keys(JSON.parse(readFileSync("schema.json", "utf8"))).join(",") + "\\n")
`,
  "scripts/build.mjs": `import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
const read = (name) => readFileSync(name, "utf8").trim()
const parts = [read("gen/schema.txt"), read("src/input.txt"), read("build.config.json"), read("lock.json"), process.env.BUILD_FLAVOR ?? "none"]
if (parts[1] === "does not build") { console.error("the source does not build"); process.exit(3) }
mkdirSync("dist", { recursive: true })
writeFileSync("dist/bundle.txt", parts.join("|") + "\\n")
// Over one chunk of the content store.
writeFileSync("dist/large.bin", Buffer.alloc(1_200_000, parts.join("|") + ";"))
`,
  "scripts/test.mjs": `import { readFileSync } from "node:fs"
const wanted = readFileSync("expected.txt", "utf8").trim()
if (!readFileSync("dist/bundle.txt", "utf8").includes(wanted)) { console.error("expected " + wanted); process.exit(1) }
`,
  "scripts/beside.mjs": `import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
mkdirSync("dist", { recursive: true })
writeFileSync("dist/beside.txt", readFileSync("beside.txt", "utf8").toUpperCase())
`,
  "schema.json": `{"id":1,"name":2}\n`,
  "src/input.txt": "one\n",
  "build.config.json": `{"minify":true}\n`,
  "lock.json": `{"left-pad":"1.0.0"}\n`,
  "expected.txt": "one\n",
  "beside.txt": "nothing else reads this\n"
}

const names = ["beside", "build", "generated", "test"] as const
type Statuses = Record<typeof names[number], string>

/** One machine: a workspace, a home and a cache directory no other client sees. */
const client = (name: string) => {
  const workspace = temporary(`${name}-ws`)
  mkdirSync(join(workspace, "node_modules", "@smthrs"), { recursive: true })
  symlinkSync(targetsPackage, join(workspace, "node_modules", "@smthrs", "targets"), "dir")
  for (const [file, text] of Object.entries(source)) write(workspace, file, text)
  return { workspace, home: temporary(`${name}-home`), cache: temporary(`${name}-cache`) }
}

type Client = ReturnType<typeof client>

/** The bytes under the directories the targets write, by path. */
const outputs = (root: string): Readonly<Record<string, string>> => {
  const found: Record<string, string> = {}
  for (const directory of ["dist", "gen"]) {
    const at = join(root, directory)
    if (!existsSync(at)) continue
    for (const entry of readdirSync(at, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const file = join(entry.parentPath, entry.name)
      found[relative(root, file)] = createHash("sha256").update(readFileSync(file)).digest("hex")
    }
  }
  return found
}

interface Outcome {
  readonly code: number
  readonly statuses: Statuses
  readonly outputs: Readonly<Record<string, string>>
  readonly stderr: string
}

const run = async (
  service: Service,
  at: Client,
  token: string,
  options: { readonly fresh?: boolean; readonly env?: Readonly<Record<string, string>> } = {}
): Promise<Outcome> => {
  // What an earlier run left is no evidence: a reused output has to be put back.
  rmSync(join(at.workspace, "dist"), { recursive: true, force: true })
  rmSync(join(at.workspace, "gen"), { recursive: true, force: true })
  // The same shape for a run that passes and one that fails, unlike what is printed.
  const resultsFile = join(at.home, "results.json")
  rmSync(resultsFile, { force: true })
  const child = spawn(
    process.execPath,
    [
      smthrsBin,
      "ci",
      "//...",
      "--format",
      "json",
      "--cache-dir",
      at.cache,
      "--results-file",
      resultsFile,
      ...(options.fresh === true ? ["--no-cache"] : [])
    ],
    {
      cwd: at.workspace,
      stdio: ["ignore", "ignore", "pipe"],
      env: {
        PATH: process.env["PATH"],
        HOME: at.home,
        TMPDIR: at.home,
        SMITHERS_CACHE_URL: service.url(),
        SMITHERS_CACHE_READ_TOKEN: token,
        SMITHERS_CACHE_WRITE_TOKEN: token,
        ...options.env
      }
    }
  )
  const said = { stderr: "" }
  child.stderr.on("data", (chunk) => said.stderr += String(chunk))
  const code = await new Promise<number>((resolve, reject) => {
    child.on("error", reject)
    child.on("close", (status) => resolve(status ?? -1))
  })
  if (!existsSync(resultsFile)) throw new Error(`no results, exit ${code}: ${said.stderr}`)
  const receipt = JSON.parse(readFileSync(resultsFile, "utf8")) as {
    readonly ok: boolean
    readonly results: ReadonlyArray<{ readonly label: string; readonly status: string }>
  }
  expect(receipt.ok, said.stderr).toBe(code === 0)
  const statuses = Object.fromEntries(receipt.results.map((result) => [result.label.split(":")[1]!, result.status]))
  expect(Object.keys(statuses).sort()).toEqual([...names])
  return { code, statuses: statuses as Statuses, outputs: outputs(at.workspace), stderr: said.stderr }
}

/** What a person reads from a run, whether a target ran or was answered. */
const verdict = ({ code, outputs: files, statuses }: Outcome) => ({
  code,
  files,
  targets: Object.fromEntries(
    Object.entries(statuses).map(([name, status]) => [name, status === "hit" || status === "ran" ? "passed" : status])
  )
})

const all = (status: string): Statuses => ({ beside: status, build: status, generated: status, test: status })

describe("a reused outcome and a fresh one", () => {
  it("agree as each input changes alone, and only what the change reaches runs", async () => {
    const service = cacheService()
    service.writers.add("writer")
    service.readers.add("reader")
    await service.start()
    const writer = client("writer")
    const control = client("control")
    let env: Record<string, string> = {}

    /** Makes one change everywhere, and compares the control with the producer and with a clean second machine. */
    const step = async (what: string, change: Readonly<Record<string, string>>, ran: Statuses, reused: Statuses) => {
      const reader = client("reader")
      for (const [name, text] of Object.entries(change)) current[name] = text
      for (const at of [writer, control, reader]) {
        for (const [name, text] of Object.entries(current)) write(at.workspace, name, text)
      }
      const [produced, fresh] = await Promise.all([
        run(service, writer, "writer", { env }),
        run(service, control, "nobody", { env, fresh: true })
      ])
      const answered = await run(service, reader, "reader", { env })
      expect(produced.statuses, `${what}: the producer. ${produced.stderr}`).toEqual(ran)
      expect(answered.statuses, `${what}: the second machine. ${answered.stderr}`).toEqual(reused)
      expect(Object.values(fresh.statuses), `${what}: the control reused something`).not.toContain("hit")
      expect(verdict(produced), what).toEqual(verdict(fresh))
      expect(verdict(answered), what).toEqual(verdict(fresh))
      return fresh
    }
    const current: Record<string, string> = {}
    const downstream: Statuses = { beside: "hit", build: "ran", generated: "hit", test: "ran" }

    const first = await step("first run", {}, all("ran"), all("hit"))
    expect(first.code).toBe(0)
    // A source, a configuration and a lockfile reach the build and its test, and nothing beside them.
    await step("source", { "src/input.txt": "one, edited\n" }, downstream, all("hit"))
    await step("configuration", { "build.config.json": `{"minify":false}\n` }, downstream, all("hit"))
    await step("lockfile", { "lock.json": `{"left-pad":"1.0.1"}\n` }, downstream, all("hit"))
    env = { BUILD_FLAVOR: "release" }
    await step("a declared variable", {}, downstream, all("hit"))
    // What a generator reads reaches everything after it, also when what it generates comes out the same.
    const generation: Statuses = { beside: "hit", build: "ran", generated: "ran", test: "ran" }
    const schema = { "schema.json": `{ "id": 1, "name": 2 }\n` }
    await step("a generator's input, with the same output", schema, generation, all("hit"))
    const wider = { "schema.json": `{"id":1,"name":2,"email":3}\n` }
    await step("a generator's input, with another output", wider, generation, all("hit"))
    // A tool is an input as well.
    await step(
      "the build's own script",
      { "scripts/build.mjs": source["scripts/build.mjs"]!.replace(`join("|")`, `join("/")`) },
      downstream,
      all("hit")
    )
    // A failure is seen by every client, each time: it is never a stored answer.
    const failed: Statuses = { beside: "hit", build: "hit", generated: "hit", test: "failed" }
    const wanted = { "expected.txt": "two\n" }
    expect((await step("a failing test", wanted, failed, failed)).code).not.toBe(0)
    expect((await step("the same failure again", {}, failed, failed)).code).not.toBe(0)
    const unbuilt: Statuses = { beside: "hit", build: "failed", generated: "hit", test: "skipped" }
    await step("a failing build", { "src/input.txt": "does not build\n" }, unbuilt, unbuilt)
    await step("a repair", { "src/input.txt": "two\n" }, downstream, all("hit"))
    // Back to a source that was checked before: the producer answers from its own store.
    const last = await step("a revert", { ...source }, {
      beside: "hit",
      build: "ran",
      generated: "hit",
      test: "ran"
    }, all("hit"))
    env = {}
    const reverted = await step("the variable dropped", {}, all("hit"), all("hit"))
    expect(reverted.outputs).toEqual(first.outputs)
    expect(last.outputs).not.toEqual(first.outputs)
  }, 600_000)

  it("agree after a credential is revoked: nothing more is read or published with it", async () => {
    const service = cacheService()
    service.writers.add("writer")
    service.readers.add("reader")
    await service.start()
    const writer = client("writer")
    expect((await run(service, writer, "writer")).statuses).toEqual(all("ran"))
    const reader = client("reader")
    expect((await run(service, reader, "reader")).statuses).toEqual(all("hit"))
    const fresh = await run(service, client("control"), "nobody", { fresh: true })
    const held = { ac: service.files("ac"), cas: service.files("cas") }

    service.readers.delete("reader")
    service.writers.delete("writer")
    // A clean machine with the revoked credential runs everything, and comes to the same answer.
    const asked = service.log.length
    const refused = await run(service, client("revoked"), "reader")
    expect(refused.statuses).toEqual(all("ran"))
    expect(verdict(refused)).toEqual(verdict(fresh))
    const answers = service.log.slice(asked)
    expect(answers.length).toBeGreaterThan(0)
    expect(new Set(answers.map((each) => each.status))).toEqual(new Set([401]))
    // One that had restored results keeps its own copies. They still answer for the same inputs and for no others.
    expect(verdict(await run(service, reader, "reader"))).toEqual(verdict(fresh))
    const edit = { "src/input.txt": "one, after revocation\n" }
    const changed = client("changed")
    for (const at of [reader, writer, changed]) write(at.workspace, "src/input.txt", edit["src/input.txt"])
    const freshEdit = await run(service, changed, "nobody", { fresh: true })
    const locally = await run(service, reader, "reader")
    expect(locally.statuses).toEqual({ beside: "hit", build: "ran", generated: "hit", test: "ran" })
    expect(verdict(locally)).toEqual(verdict(freshEdit))
    // A revoked writer's result reaches nobody.
    expect(verdict(await run(service, writer, "writer"))).toEqual(verdict(freshEdit))
    expect({ ac: service.files("ac"), cas: service.files("cas") }).toEqual(held)
    // A new credential for the same store is answered by what was published while the old one held.
    service.readers.add("rotated")
    const rotated = await run(service, client("rotated"), "rotated")
    expect(rotated.statuses).toEqual(all("hit"))
    expect(verdict(rotated)).toEqual(verdict(fresh))
  }, 600_000)

  it("agree while the service is away, after it restarts, and when what it kept is gone or damaged", async () => {
    const service = cacheService()
    service.writers.add("writer")
    service.readers.add("reader")
    await service.start()
    expect((await run(service, client("writer"), "writer")).statuses).toEqual(all("ran"))
    const fresh = await run(service, client("control"), "nobody", { fresh: true })

    await service.stop()
    const away = await run(service, client("away"), "reader")
    expect(away.statuses).toEqual(all("ran"))
    expect(verdict(away)).toEqual(verdict(fresh))

    // The same port and the same store: a clean machine is answered, and so is the one that had to run.
    await service.start()
    const back = client("back")
    const restarted = await run(service, back, "reader")
    expect(restarted.statuses).toEqual(all("hit"))
    expect(verdict(restarted)).toEqual(verdict(fresh))
    const again = await run(service, back, "reader")
    expect(again.statuses).toEqual(all("hit"))
    expect(verdict(again)).toEqual(verdict(fresh))

    // Damaged first, then missing: neither is put into a checkout.
    for (const name of service.files("cas")) {
      const file = join(service.store, "cas", name)
      const bytes = readFileSync(file)
      bytes[0] = bytes[0]! ^ 0xff
      writeFileSync(file, bytes)
    }
    const damaged = await run(service, client("damaged"), "reader")
    expect(verdict(damaged)).toEqual(verdict(fresh))
    expect(damaged.statuses.build).toBe("ran")
    for (const name of service.files("cas")) rmSync(join(service.store, "cas", name))
    const missing = await run(service, client("missing"), "reader")
    expect(verdict(missing)).toEqual(verdict(fresh))
    expect(missing.statuses.build).toBe("ran")
  }, 600_000)
})
