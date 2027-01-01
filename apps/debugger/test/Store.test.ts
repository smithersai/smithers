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

const revisionRecord = (revision: number, source: string): Store.RevisionRecord => ({
  revision,
  digest: Store.digestOf(source),
  savedAt: new Date().toISOString(),
  note: `Saved revision ${revision}`,
  description: null,
})

const saveScript = (store: Store.Store, source: string) => {
  const revision = store.stageRevision("alpha", source)
  store.commitRevision("alpha", revisionRecord(revision, source))
  return revision
}

const skillDetails = { description: "Audit skill", scriptId: "alpha", scriptRevision: 1 }

const damage = {
  malformed: () => "{",
  missing: () => undefined,
  "invalid shape": () => '{"revisions": [{}]}',
  stale: (original: string) => {
    const record = JSON.parse(original)
    return JSON.stringify({ ...record, revisions: record.revisions.slice(0, 1) })
  },
}

const damageMetadata = (file: string, corrupt: (original: string) => string | undefined) => {
  const damaged = corrupt(fs.readFileSync(file, "utf8"))
  if (damaged === undefined) fs.unlinkSync(file)
  else fs.writeFileSync(file, damaged)
  return damaged
}

it.each(Object.entries(damage))("protects script revisions and metadata when the index is %s", (_label, corrupt) => {
  const root = makeRoot()
  const original = Store.open(root)
  expect(saveScript(original, "// first")).toBe(1)
  expect(saveScript(original, "// second")).toBe(2)
  const file = path.join(root, "scripts", "alpha", "meta.json")
  const damaged = damageMetadata(file, corrupt)

  const store = Store.open(root)
  expect(() => store.stageRevision("alpha", "// attempted replacement")).toThrow(/revision history/i)
  expect(store.source("alpha", 1)).toBe("// first")
  expect(store.source("alpha", 2)).toBe("// second")
  expect(store.source("alpha", 3)).toBeUndefined()
  expect(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined).toBe(damaged)
})

it.each(Object.entries(damage))("protects skill documents and metadata when the index is %s", (_label, corrupt) => {
  const root = makeRoot()
  const original = Store.open(root)
  expect(original.saveSkill("audit", "# First", skillDetails).revision).toBe(1)
  expect(original.saveSkill("audit", "# Second", skillDetails).revision).toBe(2)
  const directory = path.join(root, "skills", "audit")
  const file = path.join(directory, "meta.json")
  const damaged = damageMetadata(file, corrupt)

  const store = Store.open(root)
  expect(() => store.saveSkill("audit", "# Attempted replacement", skillDetails)).toThrow(/revision history/i)
  expect(store.skillText("audit", 1)).toBe("# First")
  expect(store.skillText("audit", 2)).toBe("# Second")
  expect(store.skillText("audit", 3)).toBeUndefined()
  expect(fs.readFileSync(path.join(directory, "SKILL.md"), "utf8")).toBe("# Second")
  expect(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined).toBe(damaged)
})

it("reuses a discarded script revision number while keeping the committed history", () => {
  const root = makeRoot()
  const store = Store.open(root)
  expect(saveScript(store, "// first")).toBe(1)
  const discarded = store.stageRevision("alpha", "// did not compile")
  expect(discarded).toBe(2)
  store.discardRevision("alpha", discarded)

  const reopened = Store.open(root)
  expect(saveScript(reopened, "// second")).toBe(2)
  expect(reopened.script("alpha")?.revisions.map((entry) => entry.note)).toEqual(["Saved revision 1", "Saved revision 2"])
  expect(reopened.source("alpha", 1)).toBe("// first")
  expect(reopened.source("alpha", 2)).toBe("// second")
})

it("refuses to commit a staged script after the index disappears", () => {
  const root = makeRoot()
  const store = Store.open(root)
  expect(saveScript(store, "// first")).toBe(1)
  const file = path.join(root, "scripts", "alpha", "meta.json")
  const backup = fs.readFileSync(file)
  const revision = store.stageRevision("alpha", "// second")
  fs.unlinkSync(file)

  expect(() => store.commitRevision("alpha", revisionRecord(revision, "// second"))).toThrow(/revision history/i)
  expect(fs.existsSync(file)).toBe(false)
  store.discardRevision("alpha", revision)
  fs.writeFileSync(file, backup)
  expect(saveScript(store, "// replacement candidate")).toBe(2)
  expect(store.source("alpha", 1)).toBe("// first")
})
