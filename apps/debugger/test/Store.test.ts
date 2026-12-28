import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import * as Server from "../src/Server.ts"
import * as Store from "../src/core/Store.ts"

const roots: Array<string> = []
const makeRoot = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smithers-debugger-store-"))
  roots.push(dir)
  return dir
}

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })

afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const revision = (store: Store.Store, id: string, text: string): number => {
  const number = store.stageRevision(id, text)
  store.commitRevision(id, { revision: number, digest: Store.digestOf(text), savedAt: new Date().toISOString(), note: null, description: null })
  return number
}
const numbers = (store: Store.Store, id: string) => store.script(id)?.revisions.map((entry) => entry.revision)
const codeOf = (work: () => unknown): unknown => {
  try {
    work()
    return undefined
  } catch (error) {
    return (error as { code?: unknown }).code
  }
}

describe("a record that cannot be read", () => {
  it("never costs a script its history", () => {
    const root = makeRoot()
    const store = Store.open(root)
    for (const text of ["// one", "// two", "// three"]) revision(store, "alpha", text)
    const meta = path.join(root, "scripts", "alpha", "meta.json")
    const recorded = fs.readFileSync(meta, "utf8")
    for (const broken of ["", "{\"id\":", "null", "7"]) {
      fs.writeFileSync(meta, broken)
      expect(codeOf(() => revision(store, "alpha", "// four"))).toBe("data_unreadable")
      expect(codeOf(() => store.script("alpha"))).toBe("data_unreadable")
      expect(fs.readFileSync(meta, "utf8")).toBe(broken)
    }
    expect([1, 2, 3].map((number) => store.source("alpha", number))).toEqual(["// one", "// two", "// three"])
    fs.writeFileSync(meta, recorded)
    expect(revision(store, "alpha", "// four")).toBe(4)
    expect(numbers(store, "alpha")).toEqual([1, 2, 3, 4])
  })

  it("never reuses a revision whose text is still on disk", () => {
    const root = makeRoot()
    const store = Store.open(root)
    revision(store, "alpha", "// one")
    revision(store, "alpha", "// two")
    fs.rmSync(path.join(root, "scripts", "alpha", "meta.json"))
    expect(revision(store, "alpha", "// three")).toBe(3)
    expect(store.source("alpha", 1)).toBe("// one")
    // A save that was cut off leaves its directory. The next one goes past it.
    store.stageRevision("alpha", "// cut off")
    expect(revision(store, "alpha", "// five")).toBe(5)
  })

  it("never costs a skill its history, and lets a broken skill be removed", () => {
    const root = makeRoot()
    const store = Store.open(root)
    const save = (text: string) => store.saveSkill("ship", text, { description: "Ship", scriptId: "alpha", scriptRevision: null })
    save("# one")
    save("# two")
    fs.writeFileSync(path.join(root, "skills", "ship", "meta.json"), "{")
    expect(codeOf(() => save("# three"))).toBe("data_unreadable")
    expect(store.skillText("ship", 1)).toBe("# one")
    fs.rmSync(path.join(root, "skills", "ship", "meta.json"))
    expect(save("# three").revision).toBe(3)
    fs.writeFileSync(path.join(root, "skills", "ship", "meta.json"), "{")
    expect(store.removeSkill("ship")).toBe(true)
    expect(store.removeSkill("ship")).toBe(false)
  })

  it("is left out of a list and does not hide the others", () => {
    const root = makeRoot()
    const store = Store.open(root)
    revision(store, "alpha", "// one")
    revision(store, "beta", "// one")
    fs.writeFileSync(path.join(root, "scripts", "alpha", "meta.json"), "{")
    fs.writeFileSync(path.join(root, "config.json"), "{")
    expect(store.scripts().map((script) => script.id)).toEqual(["beta"])
    expect(store.config()).toEqual({ ui: false })
  })
})

describe("the data directory", () => {
  it("refuses a directory that holds something else, and changes nothing in it", () => {
    const root = makeRoot()
    const manifest = "{ \"name\": \"my-app\", \"dependencies\": { \"effect\": \"*\" } }"
    fs.writeFileSync(path.join(root, "package.json"), manifest)
    fs.mkdirSync(path.join(root, "node_modules", "effect"), { recursive: true })
    fs.writeFileSync(path.join(root, "node_modules", "effect", "mine.txt"), "mine")
    for (const readOnly of [false, true]) expect(codeOf(() => Store.open(root, { readOnly }))).toBe("data_refused")
    expect(fs.readFileSync(path.join(root, "package.json"), "utf8")).toBe(manifest)
    expect(fs.readFileSync(path.join(root, "node_modules", "effect", "mine.txt"), "utf8")).toBe("mine")
    expect(fs.readdirSync(root).sort()).toEqual(["node_modules", "package.json"])

    const notes = makeRoot()
    fs.writeFileSync(path.join(notes, "todo.txt"), "x")
    expect(codeOf(() => Store.open(notes))).toBe("data_refused")
    expect(codeOf(() => Store.open(path.join(notes, "todo.txt")))).toBe("data_refused")
    expect(fs.readdirSync(notes)).toEqual(["todo.txt"])
  })

  it("replaces a link of its own and never a directory", () => {
    const root = makeRoot()
    Store.open(root).close()
    const link = path.join(root, "node_modules", "effect")
    const target = fs.readlinkSync(link)
    fs.rmSync(link)
    fs.symlinkSync("/moved/checkout", link)
    Store.open(root).close()
    expect(fs.readlinkSync(link)).toBe(target)
    fs.rmSync(link)
    fs.mkdirSync(link)
    fs.writeFileSync(path.join(link, "mine.txt"), "mine")
    expect(codeOf(() => Store.open(root))).toBe("data_refused")
    expect(fs.readFileSync(path.join(link, "mine.txt"), "utf8")).toBe("mine")
  })

  it("belongs to one process at a time, and says which", () => {
    const root = makeRoot()
    const first = Store.open(root, { holder: "the first one" })
    expect(() => Store.open(root)).toThrow(`${root} is in use by the first one`)
    expect(codeOf(() => Store.open(root))).toBe("data_in_use")
    revision(first, "alpha", "// one")
    // Reading needs no lock.
    expect(numbers(Store.open(root, { readOnly: true }), "alpha")).toEqual([1])
    first.close()
    const second = Store.open(root)
    expect(revision(second, "alpha", "// two")).toBe(2)
    second.close()
  })

  it("is created by a writer and never by a reader", () => {
    const root = path.join(makeRoot(), "new")
    const reader = Store.open(root, { readOnly: true })
    expect([reader.scripts(), reader.runs(), reader.skills(), reader.config()]).toEqual([[], [], [], { ui: false }])
    expect(fs.existsSync(root)).toBe(false)
  })

  it("is closed to other accounts, and keeps its token across restarts", () => {
    const parent = makeRoot()
    const root = path.join(parent, "data")
    fs.mkdirSync(root, { mode: 0o755 })
    const first = Store.open(root)
    expect(fs.statSync(root).mode & 0o777).toBe(0o700)
    expect(fs.statSync(path.join(root, "token")).mode & 0o777).toBe(0o600)
    expect(first.token).toMatch(/^[\w-]{43}$/)
    expect(Store.readToken(root)).toBe(first.token)
    first.close()
    const second = Store.open(root)
    expect(second.token).toBe(first.token)
    second.close()
    expect(Store.readToken(parent)).toBeUndefined()
  })

  it("keeps the run index in step with what it writes", () => {
    const store = Store.open(makeRoot())
    const record = (runId: string, startedAt: string): Store.RunRecord => ({ runId, scriptId: "alpha", revision: 1, startedAt, skill: null, retryOf: null })
    expect(store.runs()).toEqual([])
    store.recordRun(record("alpha-1", "2026-01-01"))
    store.recordRun(record("alpha-2", "2026-01-02"))
    expect(store.runs().map((run) => run.runId)).toEqual(["alpha-2", "alpha-1"])
    store.removeRun("alpha-2")
    expect(store.runs().map((run) => run.runId)).toEqual(["alpha-1"])
    expect(store.run("alpha-1")?.scriptId).toBe("alpha")
    expect(store.run("alpha-2")).toBeUndefined()
  })
})

describe("debugger store and server hardening", () => {
  it("refuses path traversal across script, run, and skill accessors without touching sibling data", () => {
    const root = makeRoot()
    const store = Store.open(root)
    const rev = store.stageRevision("alpha", "// alpha")
    store.commitRevision("alpha", {
      revision: rev,
      digest: Store.digestOf("// alpha"),
      savedAt: new Date().toISOString(),
      note: null,
      description: null,
    })

    for (const bad of ["../scripts", "../../etc", "a/b", "a\\b", "..", ".", "bad\0name", ""]) {
      expect(() => store.removeSkill(bad)).toThrow(Store.UnsafeName)
      expect(() => store.skill(bad)).toThrow(Store.UnsafeName)
      expect(() => store.skillText(bad, 1)).toThrow(Store.UnsafeName)
      expect(() => store.scriptFile(bad, 1)).toThrow(Store.UnsafeName)
      expect(() => store.run(bad)).toThrow(Store.UnsafeName)
    }
    expect(store.script("alpha")?.revisions).toHaveLength(1)
  })

  it("rejects non-positive or non-integer skill revisions and leaves no temp files after atomic writes", () => {
    const root = makeRoot()
    const store = Store.open(root)
    store.saveSkill("audit", "# Audit", { description: "Audit skill", scriptId: "alpha", scriptRevision: 1 })
    expect(store.skillText("audit", 1)).toBe("# Audit")

    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => store.skillText("audit", bad)).toThrow(Store.UnsafeName)
    }

    for (let i = 0; i < 10; i++) {
      store.setConfig({ ui: i % 2 === 0 })
    }
    expect(fs.readdirSync(root).filter((f) => f.endsWith(".tmp"))).toEqual([])
  })

  it("refuses symlink escapes out of the static UI directory", async () => {
    const root = makeRoot()
    const uiDir = path.join(root, "ui")
    const assetsDir = path.join(uiDir, "assets")
    fs.mkdirSync(assetsDir, { recursive: true })
    fs.writeFileSync(path.join(uiDir, "index.html"), "<!doctype html><title>ok</title>")
    const outside = path.join(root, "secret.txt")
    fs.writeFileSync(outside, "do-not-serve")
    fs.symlinkSync(outside, path.join(assetsDir, "escape.js"))

    const port = await freePort()
    const server = await Server.listen({
      port,
      dataDir: root,
      token: "unused-by-static-files",
      ui: () => uiDir,
      cli: { fetch: async () => new Response("ok") } as unknown as Server.Options["cli"],
    })
    try {
      const ok = await fetch(`${server.url}/`)
      expect(ok.status).toBe(200)
      const escaped = await fetch(`${server.url}/assets/escape.js`)
      expect(escaped.status).toBe(404)
    } finally {
      await server.close()
    }
  })
})

it("preserves line endings and final newlines in script digests", () => {
  const lf = Store.digestOf("// alpha\n")
  const crlf = Store.digestOf("// alpha\r\n")
  const unterminated = Store.digestOf("// alpha")

  expect(lf).not.toBe(crlf)
  expect(lf).not.toBe(unterminated)
  expect(crlf).not.toBe(unterminated)
})
