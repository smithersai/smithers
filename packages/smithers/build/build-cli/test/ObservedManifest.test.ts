/**
 * Verified per-path producer output manifests and virtual preflight overlays:
 * capture, CAS persistence, untrusted-cache validation, topological overlay
 * composition, and soundness across negative reads, listings, link counts,
 * symlinks, deletions, executable metadata, overlapping producers, and
 * conservative fallback. Real files in temporary directories throughout.
 */
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import * as NodeFs from "node:fs"
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"
import * as Zlib from "node:zlib"
import { afterEach, describe, expect, it } from "vitest"
import * as Diagnostic from "../src/Diagnostic.ts"
import * as Machine from "../src/internal/Machine.ts"
import * as ObservedManifest from "../src/internal/ObservedManifest.ts"
import * as ObservedOverlay from "../src/internal/ObservedOverlay.ts"
import * as ObservedReads from "../src/internal/ObservedReads.ts"
import * as RecordStore from "../src/internal/RecordStore.ts"

const created: Array<string> = []
afterEach(async () => {
  for (const directory of created.splice(0)) await Fs.rm(directory, { recursive: true, force: true })
})

const tempDir = async (prefix = "smthrs-observed-manifest-"): Promise<string> => {
  const dir = await Fs.realpath(await Fs.mkdtemp(Path.join(Os.tmpdir(), prefix)))
  created.push(dir)
  return dir
}

const archiveA = "a".repeat(64)
const archiveB = "b".repeat(64)
const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex")

const writeFileAt = async (root: string, rel: string, text: string, mode?: number): Promise<string> => {
  const full = Path.join(root, rel)
  await Fs.mkdir(Path.dirname(full), { recursive: true })
  await Fs.writeFile(full, text)
  if (mode !== undefined) await Fs.chmod(full, mode)
  return full
}

/**
 * POSIX directory-link semantics (`nlink = 2 + direct subdirs`) over `defaultIo`,
 * so `dirLinks` unit tests behave identically on Linux (ext4/tmpfs) and macOS (APFS).
 */
const posixIo: ObservedReads.Io = {
  ...ObservedReads.defaultIo,
  lstat: (path) => {
    const stats = ObservedReads.defaultIo.lstat(path)
    if (!stats.isDirectory()) return stats
    let subdirs = 0
    for (const name of ObservedReads.defaultIo.readdir(path)) {
      try {
        if (ObservedReads.defaultIo.lstat(Path.join(path, name)).isDirectory()) subdirs += 1
      } catch {
        // Entry disappeared between readdir and lstat.
      }
    }
    return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, { nlink: 2 + subdirs })
  }
}

const writeRawManifest = async (
  cas: string,
  text: string,
  entries: number
): Promise<ObservedManifest.Reference> => {
  const bytes = Zlib.gzipSync(text)
  const digest = createHash("sha256").update(bytes).digest("hex")
  await Fs.mkdir(cas, { recursive: true })
  await Fs.writeFile(Path.join(cas, digest), bytes)
  return { digest, entries, bytes: bytes.length }
}

const buildManifest = (
  archive: string,
  entries: ReadonlyArray<readonly [string, string]>,
  gone: ReadonlyArray<string> = [],
  omitted: ReadonlyArray<string> = []
): ObservedManifest.Manifest => ({
  archive,
  entries: new Map(entries),
  gone,
  omitted
})

const changedWith = (
  record: ObservedReads.Record,
  root: string,
  overlay: ObservedOverlay.Overlay | undefined,
  options: {
    readonly io?: ObservedReads.Io | undefined
    readonly answered?: ((label: string) => ReadonlySet<string> | undefined) | undefined
    readonly served?: ((label: string) => ReadonlySet<string> | undefined) | undefined
    readonly holds?: ((names: ReadonlyArray<string>) => ReadonlySet<string> | undefined) | undefined
  } = {}
): string | undefined =>
  ObservedReads.changed(
    record,
    root,
    undefined,
    options.io,
    options.answered,
    {},
    undefined,
    options.served,
    options.holds,
    undefined,
    overlay
  )

describe("ObservedManifest capture, storage and untrusted CAS validation", () => {
  it("captures, writes, verifies, and round-trips manifests and record references", async () => {
    const base = await tempDir()
    const root = Path.join(base, "ws")
    const cas = Path.join(base, "cas")
    await writeFileAt(root, "dist/index.d.ts", "export declare const n: number\n")
    await writeFileAt(root, "dist/index.js", "export const n = 1\n")
    await writeFileAt(root, "dist/cli.sh", "#!/bin/sh\necho ok\n", 0o755)
    await Fs.symlink("index.d.ts", Path.join(root, "dist/alias.d.ts"))

    const allowPath = (name: string): boolean => ObservedReads.keptName(name, [])
    const captured = ObservedManifest.capture({
      archive: archiveA,
      keep: ["dist/index.js", "dist", "dist/cli.sh", "dist/alias.d.ts", "dist/index.d.ts"],
      gone: ["stale.txt"],
      omitted: ["/outside/cache/b", "/outside/cache/a", "/outside/cache/a"],
      resolveHostPath: (name) => Path.join(root, name),
      measure: ObservedReads.measure,
      allowPath
    })
    expect(captured).toBeDefined()
    expect(captured!.verifyStable()).toBe(true)
    expect(captured!.draft.entries.map(([path]) => path)).toEqual([
      "dist",
      "dist/alias.d.ts",
      "dist/cli.sh",
      "dist/index.d.ts",
      "dist/index.js"
    ])
    expect(captured!.draft.omitted).toEqual(["/outside/cache/a", "/outside/cache/b"])

    const ref = await ObservedManifest.write(cas, captured!.draft)
    expect(ObservedManifest.isReference(ref)).toBe(true)
    expect(ref.entries).toBe(5)
    expect((await Fs.stat(Path.join(cas, ref.digest))).size).toBe(ref.bytes)

    const loaded = await ObservedManifest.read(cas, ref, { archive: archiveA, gone: ["stale.txt"], allowPath })
    expect(loaded).toBeDefined()
    expect(loaded!.archive).toBe(archiveA)
    expect(loaded!.gone).toEqual(["stale.txt"])
    expect(loaded!.stats?.get("dist/cli.sh")).toEqual([0o755, 1])
    expect(loaded!.omitted).toEqual(["/outside/cache/a", "/outside/cache/b"])
    expect([...loaded!.entries]).toEqual([
      ["dist", "d"],
      ["dist/alias.d.ts", "l:index.d.ts"],
      ["dist/cli.sh", `f:${digestOf("#!/bin/sh\necho ok\n")}:x`],
      ["dist/index.d.ts", `f:${digestOf("export declare const n: number\n")}`],
      ["dist/index.js", `f:${digestOf("export const n = 1\n")}`]
    ])

    // Round-trips inside Record.kept through RecordStore and survives ObservedReads.anchored().
    const record: ObservedReads.Record = {
      reads: [["src/a.ts", "f:00"]],
      lists: [],
      from: [["//:install", "i1"]],
      given: [["deps/x", "f:11", 0]],
      left: true,
      kept: { archive: archiveA, outside: [], gone: ["stale.txt"], manifest: ref },
      id: "r1"
    }
    const entry = await RecordStore.save(cas, ObservedReads.store(record, [])!)
    const [restored] = await RecordStore.load(cas, entry)
    expect(restored?.kept?.manifest).toEqual(ref)
    const anchored = ObservedReads.anchored(restored!, () => "i2")
    expect(anchored?.kept?.manifest).toEqual(ref)
    expect(anchored?.kept?.archive).toBe(archiveA)

    const empty = ObservedManifest.empty(archiveB)
    expect(empty).toEqual({ archive: archiveB, entries: new Map(), gone: [], omitted: [] })

    // Deletion-only manifest (0 entries, non-empty gone) also round-trips cleanly.
    const deletionOnly = ObservedManifest.capture({
      archive: archiveB,
      keep: [],
      gone: ["old.txt"],
      resolveHostPath: (name) => Path.join(root, name),
      measure: ObservedReads.measure,
      allowPath
    })
    expect(deletionOnly).toBeDefined()
    const delRef = await ObservedManifest.write(cas, deletionOnly!.draft)
    expect(delRef.entries).toBe(0)
    const delLoaded = await ObservedManifest.read(cas, delRef, { archive: archiveB, gone: ["old.txt"], allowPath })
    expect(delLoaded).toEqual({ archive: archiveB, entries: new Map(), gone: ["old.txt"], omitted: [] })
  })

  it("detects concurrent mutation after capture via verifyStable", async () => {
    const root = await tempDir()
    const file = await writeFileAt(root, "dist/a.js", "v1\n")
    const captured = ObservedManifest.capture({
      archive: archiveA,
      keep: ["dist", "dist/a.js"],
      gone: [],
      resolveHostPath: (name) => Path.join(root, name),
      measure: ObservedReads.measure,
      allowPath: (name) => ObservedReads.keptName(name, [])
    })
    expect(captured).toBeDefined()
    expect(captured!.verifyStable()).toBe(true)
    const cas = Path.join(root, "cas")
    expect(await ObservedManifest.keep(cas, captured)).toEqual(await ObservedManifest.write(cas, captured!.draft))
    // A store that cannot take it, and a run whose files nothing captured: the files are kept without a manifest.
    expect(await ObservedManifest.keep(Path.join(file, "cas"), captured)).toBeUndefined()
    expect(await ObservedManifest.keep(cas, undefined)).toBeUndefined()
    await Fs.writeFile(file, "v2-longer\n")
    expect(captured!.verifyStable()).toBe(false)
    expect(await ObservedManifest.keep(cas, captured)).toBeUndefined()
  })

  it("refuses invalid shapes, disallowed paths, non-concrete states, and inconsistent trees at capture", async () => {
    const root = await tempDir()
    await writeFileAt(root, "a", "file")
    await writeFileAt(root, "dist/x.js", "js")
    const allowPath = (name: string): boolean => ObservedReads.keptName(name, [])
    const base = {
      archive: archiveA,
      keep: ["dist/x.js"],
      gone: [] as ReadonlyArray<string>,
      resolveHostPath: (name: string) => Path.join(root, name),
      measure: ObservedReads.measure,
      allowPath
    }
    expect(ObservedManifest.capture({ ...base, keep: ["dist/missing.js"] })).toBeUndefined()
    // If an output disappears during measurement, the digest alone cannot certify it.
    await writeFileAt(root, "dist/transient.js", "temporary")
    expect(ObservedManifest.capture({
      ...base,
      keep: ["dist/transient.js"],
      measure: (file) => {
        const state = ObservedReads.measure(file)
        NodeFs.unlinkSync(file)
        return state
      }
    })).toBeUndefined()
    expect(ObservedManifest.capture({ ...base, archive: "not-hex" })).toBeUndefined()
    expect(ObservedManifest.capture({ ...base, keep: ["dist/x.js", "dist/x.js"] })).toBeUndefined()
    expect(ObservedManifest.capture({ ...base, keep: [".git/hooks/pre-commit"] })).toBeUndefined()
    expect(ObservedManifest.capture({ ...base, keep: ["../escape"] })).toBeUndefined()
    expect(ObservedManifest.capture({ ...base, keep: [`${Machine.anchor}/home/x`] })).toBeUndefined()
    expect(ObservedManifest.capture({ ...base, keep: ["dist/x.js"], gone: ["dist/x.js"] })).toBeUndefined()
    expect(ObservedManifest.capture({ ...base, keep: ["dist/x.js"], gone: ["dist"] })).toBeUndefined()
    expect(ObservedManifest.capture({ ...base, gone: ["stale.txt", "stale.txt"] })).toBeUndefined()
    expect(ObservedManifest.capture({ ...base, gone: ["../outside"] })).toBeUndefined()
    // Enforce the ceiling on distinct omitted outputs, after deduplication.
    const omissions = Array.from({ length: ObservedManifest.maximumEntries + 1 }, (_, index) => `/output/${index}`)
    expect(ObservedManifest.capture({ ...base, omitted: omissions })).toBeUndefined()
    expect(ObservedManifest.capture({ ...base, omitted: ["/dist", "/dist"] })?.draft.omitted).toEqual(["/dist"])
    expect(ObservedManifest.capture({ ...base, omitted: ["relative/path"] })).toBeUndefined()
    expect(ObservedManifest.capture({ ...base, omitted: ["/a/../b"] })).toBeUndefined()
    for (const badState of ["-", "?", "*", "f:*", "!EACCES", "o:4096", "l:", "l:bad\0link"]) {
      expect(ObservedManifest.capture({ ...base, measure: () => badState })).toBeUndefined()
    }
    // File cannot be listed as parent of another kept entry.
    expect(
      ObservedManifest.capture({
        ...base,
        keep: ["a", "a/child"],
        resolveHostPath: (name) => Path.join(root, name === "a/child" ? "dist/x.js" : name)
      })
    ).toBeUndefined()
  })

  it("rejects malformed manifest references and tampered, oversized, or misaligned CAS manifests", async () => {
    const base = await tempDir()
    const root = Path.join(base, "ws")
    const cas = Path.join(base, "cas")
    await writeFileAt(root, "dist/a.d.ts", "export type A = 1\n")
    const allowPath = (name: string): boolean => ObservedReads.keptName(name, [])
    const expected: ObservedManifest.Expected = { archive: archiveA, gone: ["gone.txt"], allowPath }
    const captured = ObservedManifest.capture({
      archive: archiveA,
      keep: ["dist", "dist/a.d.ts"],
      gone: ["gone.txt"],
      resolveHostPath: (name) => Path.join(root, name),
      measure: ObservedReads.measure,
      allowPath
    })!
    const ref = await ObservedManifest.write(cas, captured.draft)
    const file = Path.join(cas, ref.digest)
    const original = await Fs.readFile(file)

    expect(await ObservedManifest.read(cas, { ...ref, entries: -1 }, expected)).toBeUndefined()
    expect(await ObservedManifest.read(cas, ref, { ...expected, archive: "invalid" })).toBeUndefined()

    // Invalid Reference shapes fail isReference and ObservedReads.asRecord.
    for (
      const bad of [
        null,
        "x",
        [],
        { digest: "bad", entries: 1, bytes: 10 },
        { digest: archiveA, entries: -1, bytes: 10 },
        { digest: archiveA, entries: ObservedManifest.maximumEntries + 1, bytes: 10 },
        { digest: archiveA, entries: 1, bytes: 0 },
        { digest: archiveA, entries: 1, bytes: 10, extra: true }
      ]
    ) {
      expect(ObservedManifest.isReference(bad)).toBe(false)
      expect(
        ObservedReads.asRecord({
          reads: [],
          lists: [],
          id: "1",
          kept: { archive: archiveA, outside: [], gone: [], manifest: bad }
        })
      ).toBeUndefined()
    }

    // Tampered bytes, wrong size, wrong entry count, missing file, directory, unreadable.
    const flipped = Buffer.from(original)
    flipped[flipped.length - 1] = flipped[flipped.length - 1]! ^ 1
    await Fs.writeFile(file, flipped)
    expect(await ObservedManifest.read(cas, ref, expected)).toBeUndefined()
    await Fs.writeFile(file, original)
    expect(await ObservedManifest.read(cas, { ...ref, bytes: ref.bytes + 1 }, expected)).toBeUndefined()
    expect(await ObservedManifest.read(cas, { ...ref, entries: ref.entries + 1 }, expected)).toBeUndefined()
    expect(await ObservedManifest.read(cas, ref, { ...expected, archive: archiveB })).toBeUndefined()
    expect(await ObservedManifest.read(cas, ref, { ...expected, gone: [] })).toBeUndefined()
    expect(await ObservedManifest.read(cas, ref, { ...expected, gone: ["other.txt"] })).toBeUndefined()

    await Fs.rm(file)
    expect(await ObservedManifest.read(cas, ref, expected)).toBeUndefined()
    await Fs.mkdir(file)
    expect(await ObservedManifest.read(cas, ref, expected)).toBeUndefined()
    await Fs.rmdir(file)
    await Fs.writeFile(file, original, { mode: 0o000 })
    if (process.getuid?.() !== 0) expect(await ObservedManifest.read(cas, ref, expected)).toBeUndefined()
    await Fs.chmod(file, 0o644)
    expect(await ObservedManifest.read(cas, ref, expected)).toBeDefined()

    // Malformed payloads with matching digest and byte length must still fail structural checks.
    const head = (overrides: Readonly<Record<string, unknown>> = {}): string =>
      JSON.stringify({
        format: ObservedManifest.format,
        archive: archiveA,
        entries: 1,
        gone: ["gone.txt"],
        complete: true,
        ...overrides
      })
    const validFile = `f:${digestOf("x")}`
    const badPayloads: ReadonlyArray<readonly [string, number]> = [
      ["null\n", 0],
      [`${head({ omitted: "invalid" })}\n`, 1],
      [`${head()}\n[42,"d"]\n`, 1],
      [`${head()}\n["dist",false]\n`, 1],
      ["", 0],
      [`${head()}\nnot-json\n`, 1],
      [`${head({ format: "smthrs-observed-manifest/99" })}\n${JSON.stringify(["dist", "d"])}\n`, 1],
      [`${head({ complete: false })}\n${JSON.stringify(["dist", "d"])}\n`, 1],
      [`${head({ extra: 1 })}\n${JSON.stringify(["dist", "d"])}\n`, 1],
      [`${head({ entries: 2 })}\n${JSON.stringify(["dist", "d"])}\n`, 2],
      [`${head({ entries: 1 })}\n${JSON.stringify(["a", "d"])}\n${JSON.stringify(["b", "d"])}\n`, 1],
      [`${head({ omitted: ["relative"] })}\n${JSON.stringify(["dist", "d"])}\n`, 1],
      [`${head({ omitted: ["/b", "/a"] })}\n${JSON.stringify(["dist", "d"])}\n`, 1],
      [`${head({ entries: 2 })}\n${JSON.stringify(["b", "d"])}\n${JSON.stringify(["a", "d"])}\n`, 2],
      [`${head({ entries: 2 })}\n${JSON.stringify(["a", "d"])}\n${JSON.stringify(["a", "d"])}\n`, 2],
      [`${head()}\n${JSON.stringify(["../escape", validFile])}\n`, 1],
      [`${head()}\n${JSON.stringify([".git/config", validFile])}\n`, 1],
      [`${head()}\n${JSON.stringify([`${Machine.anchor}/home/x`, validFile])}\n`, 1],
      [`${head()}\n${JSON.stringify(["gone.txt", validFile])}\n`, 1],
      [`${head()}\n${JSON.stringify(["gone.txt/child", validFile])}\n`, 1],
      [`${head()}\n${JSON.stringify(["dist/x", "-"])}\n`, 1],
      [`${head()}\n${JSON.stringify(["dist/x", "?"])}\n`, 1],
      [`${head()}\n${JSON.stringify(["dist/x", "!EIO"])}\n`, 1],
      [`${head()}\n${JSON.stringify(["dist/x", "o:4096"])}\n`, 1],
      [`${head()}\n${JSON.stringify(["dist", "d", 0o755])}\n`, 1],
      [`${head()}\n${JSON.stringify(["dist", "d", 0o755, 2])}\n`, 1],
      [`${head()}\n${JSON.stringify(["dist", "d", 0o10000, -1])}\n`, 1],
      [`${head()}\n${JSON.stringify(["dist/x", validFile, 0o644, 0])}\n`, 1],
      [`${head()}\n${JSON.stringify(["dist/x", validFile, 0o644, 1.5])}\n`, 1],
      [`${head()}\n${JSON.stringify(["dist/x", validFile, 0o755, 1])}\n`, 1],
      [`${head()}\n${JSON.stringify(["dist/x", validFile + ":x", 0o644, 1])}\n`, 1],
      [`${head({ entries: 2 })}\n${JSON.stringify(["dist", validFile])}\n${JSON.stringify(["dist/x", validFile])}\n`, 2]
    ]
    for (const [text, count] of badPayloads) {
      const badRef = await writeRawManifest(cas, text, count)
      expect(await ObservedManifest.read(cas, badRef, expected), text).toBeUndefined()
    }

    // Split a multibyte character across gunzip chunks. The following entry
    // must survive either final-line convention without inheriting fragments.
    const prefix = head({ entries: 2 }) + "\n"
    const padding = " ".repeat(Zlib.constants.Z_DEFAULT_CHUNK - Buffer.byteLength(prefix) - 3)
    const split = padding + JSON.stringify(["é", validFile])
    const last = JSON.stringify(["雪", "d"])
    for (const end of ["", "\n"]) {
      const payload = prefix + split + "\n" + last + end
      const splitRef = await writeRawManifest(cas, payload, 2)
      const limits = { bytes: Buffer.byteLength(payload), line: Buffer.byteLength(split) }
      const manifest = await ObservedManifest.read(cas, splitRef, expected, limits)
      expect(manifest?.entries).toEqual(new Map([["é", validFile], ["雪", "d"]]))
      expect(await ObservedManifest.read(cas, splitRef, expected, { ...limits, line: limits.line - 1 }))
        .toBeUndefined()
    }

    const invalidSplit = await writeRawManifest(cas, prefix + padding + "[\"é\",false]\n" + last, 2)
    expect(await ObservedManifest.read(cas, invalidSplit, expected)).toBeUndefined()

    // Invalid records must be rejected both across chunks and at EOF.
    for (const end of ["", "\n"]) {
      const bad = await writeRawManifest(cas, prefix + split + "\n" + split + end, 2)
      expect(await ObservedManifest.read(cas, bad, expected)).toBeUndefined()
    }

    // Decompression bomb and line limits fail closed before buffering whole payload.
    const bomb = await writeRawManifest(
      cas,
      `${head({ entries: 1, gone: [] })}\n["${"a".repeat(2 * 1024 * 1024)}","${validFile}"]\n`,
      1
    )
    expect(bomb.bytes).toBeLessThan(64 * 1024)
    expect(
      await ObservedManifest.read(cas, bomb, { archive: archiveA, gone: [], allowPath }, {
        bytes: 256 * 1024,
        line: 256 * 1024
      })
    ).toBeUndefined()
    expect(
      await ObservedManifest.read(cas, bomb, { archive: archiveA, gone: [], allowPath }, {
        bytes: 16 * 1024 * 1024,
        line: 1024
      })
    ).toBeUndefined()
  })

  it.skipIf(process.platform === "win32")(
    "opens only regular manifest CAS objects, refusing symlinks and FIFOs without blocking",
    async () => {
      const base = await tempDir()
      const cas = Path.join(base, "cas")
      const allowPath = (name: string): boolean => ObservedReads.keptName(name, [])
      const expected: ObservedManifest.Expected = { archive: archiveA, gone: [], allowPath }
      const ref = await ObservedManifest.write(cas, { archive: archiveA, entries: [["dist", "d"]], gone: [] })
      const file = Path.join(cas, ref.digest)

      await Fs.rename(file, `${file}.saved`)
      await Fs.symlink(`${file}.saved`, file)
      expect(await ObservedManifest.read(cas, ref, expected)).toBeUndefined()

      await Fs.unlink(file)
      execFileSync("mkfifo", [file])
      let rescued = false
      const unblock = setTimeout(() => {
        rescued = true
        const fd = NodeFs.openSync(file, NodeFs.constants.O_RDWR | NodeFs.constants.O_NONBLOCK)
        NodeFs.closeSync(fd)
      }, 2000)
      try {
        expect(await ObservedManifest.read(cas, ref, expected)).toBeUndefined()
        expect(rescued).toBe(false)
      } finally {
        clearTimeout(unblock)
      }
    }
  )
})

describe("virtual output filesystem", () => {
  const file = `f:${digestOf("output")}`
  const producer = (manifest: ObservedManifest.Manifest): ObservedOverlay.Layer => ({
    label: "//:build",
    ids: new Set(["current"]),
    manifest
  })
  const view = (root: string, manifest: ObservedManifest.Manifest, io: ObservedOverlay.FileSystemView = posixIo) =>
    ObservedOverlay.createVirtualView(
      ObservedOverlay.composeOverlay([producer(manifest)])!,
      root,
      ObservedReads.measure,
      io
    )

  it("composes nothing where the records of a step that hold disagree about what it left", () => {
    const one = buildManifest(archiveA, [["dist", "d"]])
    const other = buildManifest(archiveB, [["dist", "d"], ["dist/b", file]])
    const ids = new Set([archiveA, archiveB])
    const agreed = ObservedOverlay.layerOf("//:build", ids, new Map([["left", one]]))
    expect(agreed).toEqual({ label: "//:build", ids, manifest: one })
    expect(ObservedOverlay.composeOverlay([agreed])?.entries.get("dist")).toBe("d")
    const split = ObservedOverlay.layerOf("//:build", ids, new Map([["left", one], ["other", other]]))
    expect(split).toBeUndefined()
    expect(ObservedOverlay.composeOverlay([split])).toBeUndefined()
  })

  it("removes old children, indexes and owners when a later layer deletes a subtree", () => {
    const before = producer(buildManifest(archiveA, [
      ["keep", "d"],
      ["keep/sub", "d"],
      ["keep/sub/result", file],
      ["other/a", file],
      ["other/b", file],
      ["stale/nested/item", file]
    ]))
    const after = producer(buildManifest(archiveB, [], ["keep/sub", "other/a", "stale/nested/item"]))
    const merged = ObservedOverlay.composeOverlay([before, after])!
    expect([...merged.entries.keys()]).toEqual(["keep", "other/b"])
    expect([...merged.owners.keys()]).toEqual(["keep", "other/b"])
    expect(merged.childrenByDir.has("keep")).toBe(false)
    expect(merged.subpathsByDir.has("keep/sub")).toBe(false)
    expect(merged.subpathsByDir.has("stale")).toBe(false)
    expect(merged.childrenByDir.get("other")).toEqual(new Set(["b"]))
    for (const path of ["keep/sub/file", "keep/sub/missing/file", "other/b/child", "other/b"]) {
      const invalid = producer(buildManifest(archiveB, [[path, "d"]]))
      expect(ObservedOverlay.composeOverlay([before, after, invalid])).toBeUndefined()
    }
  })

  it("matches the path boundary of every omitted subtree and separates host and workspace roots", async () => {
    const root = await tempDir()
    const names = [".", "src", "src/a", "src/ab", "src/a/b", "/", "/src", "/src/a", "/src/a/b", "/src/ab"]
    for (const omitted of [[], ["."], ["/"], ["src/a"], ["/src/a"], ["src", "/src/a"]]) {
      const overlay = view(root, buildManifest(archiveA, [], [], omitted))
      for (const name of names) {
        const expected = omitted.some((path) => {
          if (path === ".") return !name.startsWith("/")
          if (path === "/") return name.startsWith("/")
          return name === path || name.startsWith(path + "/")
        })
        expect(overlay.isOmitted(name), JSON.stringify({ omitted, name })).toBe(expected)
      }
    }
    const host = view(root, buildManifest(archiveA, [], [], ["/src/a"]))
    expect(host.measure("/src/a/b")).toBe(ObservedOverlay.unverified)
    expect(() => host.io.readdir("/src")).toThrow(/EIO/)
    expect(() => host.io.lstat("/src/a/b")).toThrow(/EIO/)
  })

  it("requires a complete replacement below a deleted directory, including its intermediate directories", async () => {
    const root = await tempDir()
    const gone = producer(buildManifest(archiveA, [], ["old"]))
    const partial = producer(buildManifest(archiveB, [["old", "d"], ["old/sub/item", file]]))
    expect(ObservedOverlay.composeOverlay([gone, partial])).toBeUndefined()
    const rebuilt = view(
      root,
      buildManifest(archiveB, [
        ["old", "d"],
        ["old/sub", "d"],
        ["old/sub/link", "l:target"]
      ], ["old"])
    )
    expect(rebuilt.io.lstat(root + "/old").nlink).toBe(3)
    expect(rebuilt.io.readlink(root + "/old/sub/link")).toBe("target")
    expect(rebuilt.onlyUnchangedOwners(".", new Map([["//:build", "current"]]))).toBe(true)
    expect(rebuilt.onlyUnchangedOwners(".", new Map())).toBe(false)
  })

  it("replaces a root layer and derives metadata even when the base directory is gone", async () => {
    const root = await tempDir()
    const missing = root + "/new"
    const overlay = view(missing, buildManifest(archiveA, [[".", "d"], ["file", file]], ["."]))
    expect(overlay.io.lstat(missing).isDirectory()).toBe(true)
    expect(overlay.io.readdir(missing)).toEqual(["file"])
    const base = await writeFileAt(root, "local", "content")
    const absolute = view(missing, buildManifest(archiveA, [[base, file]]))
    expect(absolute.measure(base)).toBe(file)
    const local = view(root, buildManifest(archiveA, [["dir", "d"]]))
    expect(local.io.lstat(root + "/./local").isFile()).toBe(true)
  })

  it("preserves the host root namespace and forwards mount and digest readers", async () => {
    const root = await tempDir()
    const base = await writeFileAt(root, "seed", "input")
    const mounted: ObservedOverlay.FileSystemView = {
      ...posixIo,
      mounts: () => [["/", root]],
      digest: (path) => ObservedReads.digestOf(path),
      lstat: (path) => posixIo.lstat(Path.join(root, path)),
      readdir: (path) => posixIo.readdir(Path.join(root, path))
    }
    const overlay = view(root, buildManifest(archiveB, [["/result", "d"]]), mounted)
    expect(overlay.io.mounts?.()).toEqual([["/", root]])
    expect(overlay.io.digest?.(base)).toBe(digestOf("input"))
    expect(overlay.io.readdir("/")).toEqual(["seed", "result"])
    expect(overlay.io.lstat("/").nlink).toBe(3)
    expect(overlay.io.lstat("/result").isDirectory()).toBe(true)
  })

  it("preserves a filesystem's unknown directory link counts instead of inferring them", async () => {
    const root = await tempDir()
    // Some filesystems report one link for every directory, regardless of its children.
    const uncounted: ObservedOverlay.FileSystemView = {
      ...ObservedReads.defaultIo,
      lstat: (path) => Object.assign(NodeFs.lstatSync(path), { nlink: 1 })
    }
    const overlay = view(root, buildManifest(archiveA, [["new", "d"], ["new/sub", "d"]]), uncounted)
    expect(overlay.io.lstat(root).nlink).toBe(1)
    expect(overlay.io.lstat(root + "/new").nlink).toBe(1)
  })

  it("does not cache a cancelled metadata lookup as a missing input", async () => {
    const root = await tempDir()
    const cancelled = AbortSignal.abort("cancelled")
    const io = {
      ...ObservedReads.defaultIo,
      lstat: (path: string) => {
        cancelled.throwIfAborted()
        return NodeFs.lstatSync(path)
      }
    }
    const overlay = view(root, buildManifest(archiveA, [["./out", file]]), io)
    expect(overlay.measure(root + "/./out")).toBe(ObservedOverlay.unverified)
    expect(overlay.unverified()).toBe(true)
    expect(() => overlay.io.lstat(root)).toThrow("cancelled")
  })

  it("distinguishes unreadable metadata from missing files and refuses an unverifiable merge", async () => {
    const root = await tempDir()
    const name = "x".repeat(512)
    const path = root + "/" + name
    const base = view(root, buildManifest(archiveA, []), ObservedReads.defaultIo)
    expect(() => base.io.lstat(path)).toThrow(expect.objectContaining({ code: "ENAMETOOLONG" }))
    expect(() => base.io.readdir(path)).toThrow(expect.objectContaining({ code: "ENAMETOOLONG" }))
    expect(base.io.lstat(root + "/./").isDirectory()).toBe(true)
    const explicit = view(root, buildManifest(archiveA, [[name, "d"]]), ObservedReads.defaultIo)
    expect(() => explicit.io.lstat(path)).toThrow(/EIO/)
    expect(() => explicit.io.readdir(path)).toThrow(/EIO/)
    expect(() => explicit.io.lstat(root)).toThrow(/EIO/)
    expect(explicit.unverified()).toBe(true)
  })

  it("merges base names and directory link counts without changing the real checkout", async () => {
    const root = await tempDir()
    const original = await writeFileAt(root, "dir/old/value", "old")
    const kept = await writeFileAt(root, "dir/keep", "retained")
    const dir = Path.dirname(kept)
    const link = Path.join(root, "local")
    await Fs.symlink("dir/keep", link)
    const manifest = buildManifest(archiveB, [["dir/new", "d"], ["dir/new/tool", file + ":x"]], ["dir/old"])
    const overlay = view(root, manifest)
    expect(overlay.hasDescendant("dir")).toBe(true)
    expect(overlay.hasDescendant("dir/new/tool")).toBe(false)
    expect(overlay.io.readdir(dir)).toEqual(["keep", "new"])
    expect(overlay.io.lstat(dir).nlink).toBe(3)
    expect(overlay.io.lstat(kept).isFile()).toBe(true)
    expect(overlay.io.readlink(link)).toBe("dir/keep")
    expect(overlay.io.readFile(kept).toString()).toBe("retained")
    expect(overlay.io.head(kept, 3).toString()).toBe("ret")
    expect(overlay.io.lstat(root).nlink).toBe(3)
    expect(overlay.io.readdir(root)).toEqual(posixIo.readdir(root))
    expect(overlay.io.readdir(dir + "/new")).toEqual(["tool"])
    const tool = overlay.io.lstat(dir + "/new/tool")
    expect(tool.mode & 0o777).toBe(0o755)
    expect(tool.isFile()).toBe(true)
    expect([tool.isBlockDevice(), tool.isCharacterDevice(), tool.isFIFO(), tool.isSocket()]).toEqual([
      false,
      false,
      false,
      false
    ])
    expect(overlay.measure(original)).toBe("-")
    expect(overlay.unverified()).toBe(false)
    expect(await Fs.readFile(original, "utf8")).toBe("old")

    const onlyDelete = view(root, buildManifest(archiveB, [], ["dir/old"]))
    expect(onlyDelete.io.lstat(dir).nlink).toBe(2)
    expect(onlyDelete.io.readdir(dir)).toEqual(["keep"])
    const explicit = view(root, buildManifest(archiveB, [["dir", "d"], ["dir/add", file]], ["dir/old"]))
    expect(explicit.io.readdir(dir)).toEqual(["keep", "add"])
    expect(explicit.io.lstat(dir).nlink).toBe(2)
  })

  it("keeps missing paths, invalid directory traversals and unverified links distinct", async () => {
    const root = await tempDir()
    const manifest = buildManifest(
      archiveB,
      [
        ["empty", "d"],
        ["link", "l:é"],
        ["plain", file]
      ],
      ["gone"],
      ["ignored"]
    )
    const overlay = view(root, manifest)
    const { io } = overlay
    const error = (operation: () => unknown, code: string) =>
      expect(operation).toThrow(expect.objectContaining({ code }))
    for (const operation of [io.lstat, io.readdir, io.readlink]) {
      for (const path of ["gone", "gone/child", "missing"]) {
        error(() => operation(root + "/" + path), "ENOENT")
      }
      error(() => operation(root + "/plain/child"), "ENOTDIR")
    }
    expect(io.readdir(root + "/empty")).toEqual([])
    error(() => io.readdir(root + "/plain"), "ENOTDIR")
    error(() => io.readlink(root + "/plain"), "EINVAL")
    expect(io.lstat(root + "/plain").mode & 0o777).toBe(0o644)
    const link = io.lstat(root + "/link")
    expect(link.isSymbolicLink()).toBe(true)
    expect(link.size).toBe(Buffer.byteLength("é"))
    expect(io.readlink(root + "/link")).toBe("é")
    expect(overlay.measure(root + "/plain/child")).toBe("-")
    expect(overlay.unverified()).toBe(false)
    for (const operation of [io.lstat, io.readdir, io.readlink]) {
      error(() => operation(root + "/ignored"), "EIO")
      error(() => operation(root + "/link/child"), "EIO")
    }
    error(() => io.readdir(root), "EIO")
    error(() => io.lstat(root), "EIO")
    expect(overlay.unverified()).toBe(true)
  })

  it("rejects a directory/file collision and refuses a partial directory listing", async () => {
    const root = await tempDir()
    const path = await writeFileAt(root, "out/source", "source")
    const parent = Path.dirname(path)
    const collision = view(root, buildManifest(archiveB, [["out/source", "d"], ["out/source/new", file]]))
    expect(collision.measure(path)).toBe(ObservedOverlay.unverified)
    expect(collision.measure(path + "/new")).toBe(ObservedOverlay.unverified)
    expect(() => collision.io.lstat(path)).toThrow(/EIO/)
    expect(() => collision.io.readdir(path)).toThrow(/EIO/)
    const replaced = view(root, buildManifest(archiveB, [["out", "l:elsewhere"]]))
    expect(() => replaced.io.readlink(parent)).toThrow(/EIO/)
    const partial = view(root, buildManifest(archiveB, [["out", "d"]], [], ["out/unknown"]))
    expect(() => partial.io.lstat(parent)).toThrow(/EIO/)
    expect(() => partial.io.readdir(parent)).toThrow(/EIO/)
    expect(partial.measure(parent + "/unknown/value")).toBe(ObservedOverlay.unverified)
    const missingParent = view(root, buildManifest(archiveB, [["missing/new", file]]))
    expect(missingParent.measure(root + "/missing/new")).toBe(ObservedOverlay.unverified)
    const base = view(root, buildManifest(archiveB, []))
    expect(() => base.io.readdir(path)).toThrow(/ENOTDIR/)
  })
})

describe("ObservedOverlay and ObservedReads.changed preflight semantics", () => {
  it("keeps virtual filesystem errors classifiable without showing paths in ordinary diagnostics", async () => {
    const root = await tempDir()
    const view = ObservedOverlay.createVirtualView(
      ObservedOverlay.composeOverlay([])!,
      root,
      ObservedReads.measure,
      ObservedReads.defaultIo
    )
    const path = Path.join(root, "missing")
    const failure = await Promise.resolve().then(() => view.io.lstat(path)).catch((cause: unknown) => cause)
    expect(failure).toBeInstanceOf(Error)
    expect(failure).toMatchObject({ code: "ENOENT", syscall: "lstat", path, message: `ENOENT: lstat '${path}'` })
    expect(Diagnostic.present(failure, { verbose: false })).toBe(Diagnostic.unknownFailure)
  })

  it("hits when read .d.ts is unchanged across producer records and misses when read .js changed", async () => {
    const root = await tempDir()
    await writeFileAt(root, "src/app.ts", "import { n } from '../dist/index'\nexport const x: number = n\n")
    const dtsV1 = "export declare const n: number\n"
    const jsV1 = "export const n = 42\n"
    const jsV2 = "export const n = 99\n"
    await writeFileAt(root, "dist/index.d.ts", dtsV1)
    await writeFileAt(root, "dist/index.js", jsV1)

    const build1: ObservedReads.Producer = {
      label: "//:build",
      id: "build-1",
      made: new Set([Path.join(root, "dist")]),
      touched: new Set([
        Path.join(root, "dist"),
        Path.join(root, "dist/index.d.ts"),
        Path.join(root, "dist/index.js")
      ])
    }
    const open = (rel: string): string => `100 openat(AT_FDCWD<${root}>, ${JSON.stringify(rel)}, O_RDONLY) = 3`
    const obsTypecheck = ObservedReads.observe(
      ObservedReads.read(() => [open("src/app.ts"), open("dist/index.d.ts")], root),
      { root, ignore: [], startedMs: Infinity, producers: [build1] }
    )
    const obsRuntime = ObservedReads.observe(ObservedReads.read(() => [open("dist/index.js")], root), {
      root,
      ignore: [],
      startedMs: Infinity,
      producers: [build1]
    })
    if ("refusal" in obsTypecheck || "refusal" in obsRuntime) throw new Error("unexpected refusal")

    // Fresh checkout: producer outputs are absent.
    await Fs.rm(Path.join(root, "dist"), { recursive: true })
    const answered = (label: string): ReadonlySet<string> | undefined =>
      label === "//:build" ? new Set(["build-2"]) : undefined

    // Without overlay, changed producer record conservatively misses.
    expect(ObservedReads.changed(obsTypecheck.record, root, undefined, undefined, answered)).toBe(
      "//:build is answered from another of its runs"
    )

    // With verified manifest for build-2 (same .d.ts, changed .js): typecheck hits, runtime misses!
    const build2Manifest = buildManifest(archiveB, [
      ["dist", "d"],
      ["dist/index.d.ts", `f:${digestOf(dtsV1)}`],
      ["dist/index.js", `f:${digestOf(jsV2)}`]
    ])
    const overlay = ObservedOverlay.composeOverlay([{
      label: "//:build",
      ids: new Set(["build-2"]),
      manifest: build2Manifest
    }])!
    expect(changedWith(obsTypecheck.record, root, overlay, { answered })).toBeUndefined()
    expect(changedWith(obsRuntime.record, root, overlay, { answered })).toBe(
      "dist/index.js, which //:build left, changed"
    )

    // Dirty workspace protection: hand-edited file on disk still misses even when manifest matches.
    await writeFileAt(root, "dist/index.d.ts", "export declare const n: string\n")
    expect(changedWith(obsTypecheck.record, root, overlay, { answered })).toBe(
      "dist/index.d.ts, which //:build left, changed"
    )
  })

  it("preserves negative reads, producer deletions, and missing-then-made conflicts", async () => {
    const root = await tempDir()
    await writeFileAt(root, "stale.txt", "tracked\n")
    const build1: ObservedReads.Producer = {
      label: "//:build",
      id: "build-1",
      made: new Set([Path.join(root, "dist")]),
      touched: new Set([Path.join(root, "dist")])
    }
    const missing = (rel: string): string =>
      `100 openat(AT_FDCWD<${root}>, ${JSON.stringify(rel)}, O_RDONLY) = -1 ENOENT (No such file or directory)`
    const obsNeg = ObservedReads.observe(ObservedReads.read(() => [missing("dist/optional.d.ts")], root), {
      root,
      ignore: [],
      startedMs: Infinity,
      producers: [build1]
    })
    if ("refusal" in obsNeg) throw new Error(obsNeg.refusal)
    const answered = (): ReadonlySet<string> => new Set(["build-2"])

    // Absent in build-2 -> hit; newly created by build-2 -> miss!
    const absentOverlay = ObservedOverlay.composeOverlay([{
      label: "//:build",
      ids: new Set(["build-2"]),
      manifest: buildManifest(archiveB, [["dist", "d"]])
    }])!
    expect(changedWith(obsNeg.record, root, absentOverlay, { answered })).toBeUndefined()

    const createdOverlay = ObservedOverlay.composeOverlay([{
      label: "//:build",
      ids: new Set(["build-2"]),
      manifest: buildManifest(archiveB, [["dist", "d"], ["dist/optional.d.ts", `f:${digestOf("x")}`]])
    }])!
    expect(changedWith(obsNeg.record, root, createdOverlay, { answered })).toBe("dist/optional.d.ts now exists")

    // Tracked file deleted by producer (`gone`): hits while producer still deletes it, misses if it stops.
    const staleRecord: ObservedReads.Record = { reads: [["stale.txt", "-"]], lists: [], id: "s1" }
    const deletingOverlay = ObservedOverlay.composeOverlay([{
      label: "//:build",
      ids: new Set(["build-2"]),
      manifest: buildManifest(archiveB, [], ["stale.txt"])
    }])!
    expect(changedWith(staleRecord, root, deletingOverlay, { answered })).toBeUndefined()
    expect(changedWith(staleRecord, root, absentOverlay, { answered })).toBe("stale.txt now exists")

    // Consumer found missing and made `out.txt`: misses if producer now writes `out.txt`.
    const madeMissing: ObservedReads.Record = {
      reads: [["out.txt", `f:${digestOf("mine")}`, "-"]],
      lists: [],
      left: true,
      id: "m1"
    }
    const collidingOverlay = ObservedOverlay.composeOverlay([{
      label: "//:build",
      ids: new Set(["build-2"]),
      manifest: buildManifest(archiveB, [["out.txt", `f:${digestOf("theirs")}`]])
    }])!
    expect(changedWith(madeMissing, root, collidingOverlay, { answered })).toBe("out.txt now exists")
  })

  it("counts missing subdirectories of a touched checkout root only for the same verified producer", async () => {
    const root = await tempDir()
    const record: ObservedReads.Record = {
      reads: [],
      lists: [],
      links: [[".", 3, []]],
      given: [[".", "d", 0]],
      from: [["//:install", "install-1"]]
    }
    const check = (id: string) => {
      const ids = new Set([id])
      const overlay = ObservedOverlay.composeOverlay([{
        label: "//:install",
        ids,
        manifest: buildManifest(archiveA, [["deps", "d"]])
      }])!
      return changedWith(record, root, overlay, { io: posixIo, answered: () => ids })
    }
    expect(check("install-1")).toBeUndefined()
    expect(check("install-2")).toBe(". gained or lost a subdirectory")
    await writeFileAt(root, "deps", "conflict")
    expect(check("install-1")).toBeDefined()
    await Fs.rm(Path.join(root, "deps"))
    await Fs.mkdir(Path.join(root, "unrelated"))
    expect(check("install-1")).toBe(". gained or lost a subdirectory")
  })

  it("verifies directory listings, entry types, link counts, and conservative links.added proofs", async () => {
    const root = await tempDir()
    await writeFileAt(root, "src/a.ts", "a\n")
    await writeFileAt(root, "src/gen.js", "v1\n")
    await writeFileAt(root, "dist/index.d.ts", "d1\n")
    await writeFileAt(root, "dist/index.js", "j1\n")

    const build1: ObservedReads.Producer = {
      label: "//:build",
      id: "build-1",
      made: new Set([Path.join(root, "dist")]),
      touched: new Set([
        Path.join(root, "dist"),
        Path.join(root, "dist/index.d.ts"),
        Path.join(root, "dist/index.js"),
        Path.join(root, "src/gen.js")
      ])
    }
    const list = (rel: string): string =>
      `100 getdents64(3<${Path.join(root, rel)}>, 0x55 /* 4 entries */, 32768) = 100`
    const stat = (rel: string): string =>
      `100 newfstatat(AT_FDCWD<${root}>, ${JSON.stringify(rel)}, {st_mode=S_IFDIR|0755, st_size=4096, ...}, 0) = 0`

    const obsList = ObservedReads.observe(ObservedReads.read(() => [list("src"), list("dist")], root), {
      root,
      ignore: [],
      startedMs: Infinity,
      io: posixIo,
      producers: [build1]
    })
    const obsLinkBase = ObservedReads.observe(ObservedReads.read(() => [stat("src")], root), {
      root,
      ignore: [],
      startedMs: Infinity,
      io: posixIo,
      producers: [build1]
    })
    const obsLinkProd = ObservedReads.observe(ObservedReads.read(() => [stat("dist")], root), {
      root,
      ignore: [],
      startedMs: Infinity,
      io: posixIo,
      producers: [build1]
    })
    if ("refusal" in obsList || "refusal" in obsLinkBase || "refusal" in obsLinkProd) throw new Error("refusal")
    expect(obsLinkProd.record.links).toEqual([["dist", 2, []]])
    const distMode = (await Fs.lstat(Path.join(root, "dist"))).mode & 0o7777

    // Remove producer outputs to simulate fresh checkout.
    await Fs.rm(Path.join(root, "dist"), { recursive: true })
    await Fs.rm(Path.join(root, "src/gen.js"))
    const answered = (): ReadonlySet<string> => new Set(["build-2"])

    const build1Manifest = buildManifest(archiveA, [
      ["dist", "d"],
      ["dist/index.d.ts", `f:${digestOf("d1\n")}`],
      ["dist/index.js", `f:${digestOf("j1\n")}`],
      ["src/gen.js", `f:${digestOf("v1\n")}`]
    ])
    const build2SameShape: ObservedManifest.Manifest = {
      ...buildManifest(archiveB, [
        ["dist", "d"],
        ["dist/index.d.ts", `f:${digestOf("d1\n")}`],
        ["dist/index.js", `f:${digestOf("j2-different\n")}`],
        ["src/gen.js", `f:${digestOf("v2-different\n")}`]
      ]),
      stats: new Map([["dist", [distMode, -1] as const]])
    }
    const prevMap = new Map<string, ObservedManifest.Manifest>([["//:build\0build-1", build1Manifest]])

    const sameShapeOverlay = ObservedOverlay.composeOverlay(
      [{ label: "//:build", ids: new Set(["build-2"]), manifest: build2SameShape }],
      prevMap
    )!
    expect(changedWith(obsList.record, root, sameShapeOverlay, { io: posixIo, answered })).toBeUndefined()
    expect(changedWith(obsLinkBase.record, root, sameShapeOverlay, { io: posixIo, answered })).toBeUndefined()
    expect(changedWith(obsLinkProd.record, root, sameShapeOverlay, { io: posixIo, answered })).toBeUndefined()

    // Without previous manifest to prove `src/gen.js` was a non-dir in links.added, fails closed!
    const noPrevOverlay = ObservedOverlay.composeOverlay([
      { label: "//:build", ids: new Set(["build-2"]), manifest: build2SameShape }
    ])!
    expect(changedWith(obsLinkBase.record, root, noPrevOverlay, { io: posixIo, answered })).toBe(
      "src/gen.js cannot be verified"
    )

    // Changing `src/gen.js` from file -> dir misses BOTH listing (changed type) and links (gained subdirectory).
    const flippedTypeOverlay = ObservedOverlay.composeOverlay(
      [{
        label: "//:build",
        ids: new Set(["build-2"]),
        manifest: buildManifest(archiveB, [
          ["dist", "d"],
          ["dist/index.d.ts", `f:${digestOf("d1\n")}`],
          ["dist/index.js", `f:${digestOf("j1\n")}`],
          ["src/gen.js", "d"]
        ])
      }],
      prevMap
    )!
    expect(changedWith(obsList.record, root, flippedTypeOverlay, { io: posixIo, answered })).toBe(
      "src/gen.js changed type"
    )
    expect(changedWith(obsLinkBase.record, root, flippedTypeOverlay, { io: posixIo, answered })).toBe(
      "src gained or lost a subdirectory"
    )

    // Adding a subdirectory under `dist` misses BOTH listing and producer-dir `links`.
    const extraSubdirOverlay = ObservedOverlay.composeOverlay(
      [{
        label: "//:build",
        ids: new Set(["build-2"]),
        manifest: buildManifest(archiveB, [
          ["dist", "d"],
          ["dist/index.d.ts", `f:${digestOf("d1\n")}`],
          ["dist/index.js", `f:${digestOf("j1\n")}`],
          ["dist/sub", "d"],
          ["src/gen.js", `f:${digestOf("v1\n")}`]
        ])
      }],
      prevMap
    )!
    expect(changedWith(obsList.record, root, extraSubdirOverlay, { io: posixIo, answered })).toBe(
      "dist gained or lost an entry"
    )
    expect(changedWith(obsLinkProd.record, root, extraSubdirOverlay, { io: posixIo, answered })).toBe(
      "dist gained or lost a subdirectory"
    )

    // A changed producer writing consumer's `own` entry in a listed directory causes a conservative miss.
    const ownListRecord: ObservedReads.Record = {
      reads: [["src", "d"]],
      lists: [["src", ObservedReads.listing(Path.join(root, "src"), ["own.txt"], posixIo)!, ["own.txt"]]],
      from: [["//:build", "build-1"]],
      given: [],
      id: "ol1"
    }
    const ownCollisionOverlay = ObservedOverlay.composeOverlay([{
      label: "//:build",
      ids: new Set(["build-2"]),
      manifest: buildManifest(archiveB, [["src/own.txt", `f:${digestOf("collision")}`]])
    }])!
    expect(changedWith(ownListRecord, root, ownCollisionOverlay, { io: posixIo, answered })).toBe(
      "src gained or lost an entry"
    )
  })

  it("checks producer permissions, symlink status and link counts with the final manifest after a checkout", async () => {
    const base = await tempDir()
    const root = Path.join(base, "ws")
    const cas = Path.join(base, "cas")
    const tool = await writeFileAt(root, "out/tool", "run", 0o755)
    const link = Path.join(root, "out/link")
    await Fs.symlink("tool", link)
    await Fs.chmod(Path.join(root, "out"), 0o700)
    const keep = ["out", "out/link", "out/tool"]
    const options = {
      archive: archiveA,
      keep,
      gone: [],
      resolveHostPath: (name: string) => Path.join(root, name),
      measure: ObservedReads.measure,
      allowPath: (name: string) => ObservedReads.keptName(name, [])
    }
    const saved = async (): Promise<ObservedManifest.Manifest> => {
      const capture = ObservedManifest.capture(options)!
      const ref = await ObservedManifest.write(cas, capture.draft)
      return (await ObservedManifest.read(cas, ref, options))!
    }
    const initial = await saved()
    const record: ObservedReads.Record = {
      reads: [],
      lists: [],
      from: [["//:build", "before"]],
      given: keep.map((path) => [path, initial.entries.get(path)!, 0]),
      stats: [["out", 0o700, -1], ["out/link", (await Fs.lstat(link)).mode & 0o7777, 1], ["out/tool", 0o755, 1]]
    }
    await Fs.chmod(tool, 0o700)
    const restricted = await saved()
    await Fs.chmod(tool, 0o755)
    await Fs.link(tool, Path.join(root, "alias"))
    const linked = await saved()
    expect(linked.stats?.get("out/tool")).toEqual([0o755, 2])
    const legacyRef = await ObservedManifest.write(cas, { archive: archiveA, entries: [...initial.entries], gone: [] })
    const legacy = (await ObservedManifest.read(cas, legacyRef, options))!
    expect(legacy.entries).toEqual(initial.entries)
    await Fs.rm(Path.join(root, "out"), { recursive: true })
    const check = (consumer: ObservedReads.Record, ...layers: Array<ObservedManifest.Manifest>) =>
      changedWith(
        consumer,
        root,
        ObservedOverlay.composeOverlay(
          layers.map((manifest) => ({ label: "//:build", ids: new Set(["after"]), manifest }))
        ),
        { answered: () => new Set(["after"]) }
      )
    expect(check(record, restricted, initial)).toBeUndefined()
    expect(check(record, initial, restricted)).toBe("out/tool changed")
    expect(check(record, linked)).toBe("out/tool changed")
    // The run saw two names and the producer left two: nothing has to be put back to say so, though the producer
    // only archives one of them. A count the producer did not leave is still another input.
    const twice: ObservedReads.Record = { ...record, stats: [["out/tool", 0o755, 2]] }
    expect(check(twice, linked)).toBeUndefined()
    expect(check(twice, initial)).toBe("out/tool changed")
    const special: ObservedManifest.Manifest = { ...linked, stats: new Map([["out/tool", [0o4755, 2]]]) }
    expect(check({ ...record, stats: [["out/tool", 0o4755, 2]] }, special)).toBe("out/tool cannot be verified")
    expect(check(record, initial, legacy)).toBe("out cannot be verified")
    expect(check(record, legacy, initial)).toBeUndefined()
    expect(NodeFs.existsSync(Path.join(root, "out"))).toBe(false)
    // Matching bytes and executable bit cannot hide edits to metadata already present on disk.
    await writeFileAt(root, "out/tool", "run", 0o700)
    await Fs.chmod(Path.join(root, "out"), 0o700)
    expect(check(record, initial)).toBe("out/tool changed")
    await Fs.chmod(tool, 0o755)
    expect(check(record, initial)).toBeUndefined()
    await Fs.link(tool, Path.join(root, "second-alias"))
    expect(check(record, initial)).toBe("out/tool changed")
  })

  it("enforces symlinks, metadata, deletions, overlaps, prior, omitted, served, made, and incomplete", async () => {
    const root = await tempDir()
    await writeFileAt(root, "old/sub/deep.txt", "tracked-old\n")
    await writeFileAt(root, "src/a.ts", "a\n")
    const answered = (): ReadonlySet<string> => new Set(["p-2"])

    // Symlink target & executable bit.
    const linkAndMode: ObservedReads.Record = {
      reads: [],
      lists: [],
      from: [["//:p", "p-1"]],
      given: [
        ["dist/link", "l:target-a", 0],
        ["dist/tool.sh", `f:${digestOf("sh")}:x`, 0]
      ],
      id: "lm1"
    }
    const matching = ObservedOverlay.composeOverlay([{
      label: "//:p",
      ids: new Set(["p-2"]),
      manifest: buildManifest(archiveB, [
        ["dist", "d"],
        ["dist/link", "l:target-a"],
        ["dist/tool.sh", `f:${digestOf("sh")}:x`]
      ])
    }])!
    expect(changedWith(linkAndMode, root, matching, { answered })).toBeUndefined()

    const wrongLink = ObservedOverlay.composeOverlay([{
      label: "//:p",
      ids: new Set(["p-2"]),
      manifest: buildManifest(archiveB, [
        ["dist", "d"],
        ["dist/link", "l:target-b"],
        ["dist/tool.sh", `f:${digestOf("sh")}:x`]
      ])
    }])!
    expect(changedWith(linkAndMode, root, wrongLink, { answered })).toBe("dist/link, which //:p left, changed")

    const wrongMode = ObservedOverlay.composeOverlay([{
      label: "//:p",
      ids: new Set(["p-2"]),
      manifest: buildManifest(archiveB, [
        ["dist", "d"],
        ["dist/link", "l:target-a"],
        ["dist/tool.sh", `f:${digestOf("sh")}`]
      ])
    }])!
    expect(changedWith(linkAndMode, root, wrongMode, { answered })).toBe("dist/tool.sh, which //:p left, changed")

    // Symlink ancestor fails closed (`cannot be verified`).
    const symlinkAncestor = ObservedOverlay.composeOverlay([{
      label: "//:p",
      ids: new Set(["p-2"]),
      manifest: buildManifest(archiveB, [["dist", "l:elsewhere"]])
    }])!
    expect(changedWith(linkAndMode, root, symlinkAncestor, { answered })).toBe(
      "dist/link, which //:p left, cannot be verified"
    )

    // `given` with `prior` (exact hash, `*`, `f:*`, and `?`).
    const priorRecord = (prior: string): ObservedReads.Record => ({
      reads: [],
      lists: [],
      from: [["//:p", "p-1"]],
      given: [["dist/tool.sh", "-", 0, prior]],
      id: `pr-${prior}`
    })
    expect(changedWith(priorRecord(`f:${digestOf("sh")}:x`), root, matching, { answered })).toBeUndefined()
    expect(changedWith(priorRecord("*"), root, matching, { answered })).toBeUndefined()
    expect(changedWith(priorRecord("f:*"), root, matching, { answered })).toBeUndefined()
    expect(changedWith(priorRecord(`f:${digestOf("other")}`), root, matching, { answered })).toBe(
      "dist/tool.sh, which //:p left, changed"
    )
    expect(changedWith(priorRecord("?"), root, matching, { answered })).toBe(
      "dist/tool.sh, which //:p left, changed"
    )

    // Recursive directory deletion masks base descendants, and recreate keeps old base files hidden.
    const overlapDelRecreate = ObservedOverlay.composeOverlay([
      {
        label: "//:clean",
        ids: new Set(["c-1"]),
        manifest: buildManifest(archiveA, [], ["old"])
      },
      {
        label: "//:gen",
        ids: new Set(["g-2"]),
        manifest: buildManifest(archiveB, [["old", "d"], ["old/new.txt", `f:${digestOf("new")}`]])
      }
    ])!
    const view = ObservedOverlay.createVirtualView(
      overlapDelRecreate,
      root,
      ObservedReads.measure,
      ObservedReads.defaultIo
    )
    expect(view.measure(Path.join(root, "old/sub/deep.txt"))).toBe("-")
    expect(view.measure(Path.join(root, "old/new.txt"))).toBe(`f:${digestOf("new")}`)
    expect(view.io.readdir(Path.join(root, "old"))).toEqual(["new.txt"])

    // Multi-producer topological overwrite (A writes v1, B overwrites v2) and conflict refusal (dir vs file).
    const abOverlay = ObservedOverlay.composeOverlay([
      {
        label: "//:a",
        ids: new Set(["a-2"]),
        manifest: buildManifest(archiveA, [["dist", "d"], ["dist/shared.txt", `f:${digestOf("v1")}`]])
      },
      {
        label: "//:b",
        ids: new Set(["b-2"]),
        manifest: buildManifest(archiveB, [["dist/shared.txt", `f:${digestOf("v2")}`]])
      }
    ])!
    const abView = ObservedOverlay.createVirtualView(abOverlay, root, ObservedReads.measure, ObservedReads.defaultIo)
    expect(abView.measure(Path.join(root, "dist/shared.txt"))).toBe(`f:${digestOf("v2")}`)
    expect(
      ObservedOverlay.composeOverlay([
        { label: "//:a", ids: new Set(["a-1"]), manifest: buildManifest(archiveA, [["dist", "d"]]) },
        {
          label: "//:b",
          ids: new Set(["b-1"]),
          manifest: buildManifest(archiveB, [["dist", `f:${digestOf("file")}`]])
        }
      ])
    ).toBeUndefined()

    // `served` always requires exact record ID match even with matching overlay.
    const servedRecord: ObservedReads.Record = {
      reads: [],
      lists: [],
      served: [["//:p", "p-1"]],
      id: "srv1"
    }
    expect(changedWith(servedRecord, root, matching, { answered, served: answered })).toBe(
      "the program //:p started, which it talked to, is not the one it talked to"
    )

    // `omitted` refuses overlapping reads conservatively while unrelated paths still hit.
    const withOmitted = ObservedOverlay.composeOverlay([{
      label: "//:p",
      ids: new Set(["p-2"]),
      manifest: buildManifest(
        archiveB,
        [["dist", "d"], ["dist/ok.txt", `f:${digestOf("ok")}`]],
        [],
        ["/cache/npm/item"]
      )
    }])!
    const readsOmitted: ObservedReads.Record = { reads: [["/cache/npm/item", "-"]], lists: [], id: "om1" }
    const readsClean: ObservedReads.Record = {
      reads: [],
      lists: [],
      from: [["//:p", "p-1"]],
      given: [["dist/ok.txt", `f:${digestOf("ok")}`, 0]],
      id: "om2"
    }
    expect(changedWith(readsOmitted, root, withOmitted, { answered })).toBe("/cache/npm/item cannot be verified")
    expect(changedWith(readsClean, root, withOmitted, { answered })).toBeUndefined()

    // `made` hits when disjoint from changed producer, misses when changed producer creates `made` path,
    // and allows an unchanged `from` producer's existing directory already referenced by `given`.
    const holdsNone = (): ReadonlySet<string> => new Set()
    const disjointMade: ObservedReads.Record = {
      reads: [],
      lists: [],
      from: [["//:p", "p-1"]],
      given: [["dist/ok.txt", `f:${digestOf("ok")}`, 0]],
      made: ["other-out"],
      id: "dm1"
    }
    const collidingMade: ObservedReads.Record = { ...disjointMade, made: ["dist"] }
    expect(changedWith(disjointMade, root, withOmitted, { answered, holds: holdsNone })).toBeUndefined()
    expect(changedWith(collidingMade, root, withOmitted, { answered, holds: holdsNone })).toBe(
      "dist, which the run made, is there now"
    )
    const unchangedOverlay = ObservedOverlay.composeOverlay([{
      label: "//:p",
      ids: new Set(["p-1"]),
      manifest: buildManifest(archiveA, [["dist", "d"], ["dist/ok.txt", `f:${digestOf("ok")}`]])
    }])!
    expect(
      changedWith(collidingMade, root, unchangedOverlay, { answered: () => new Set(["p-1"]), holds: holdsNone })
    ).toBeUndefined()

    // Partial overlay that omits a changed `from` producer fails closed.
    const partialOverlay = ObservedOverlay.composeOverlay([{
      label: "//:other",
      ids: new Set(["o-1"]),
      manifest: buildManifest(archiveA, [])
    }])!
    expect(changedWith(readsClean, root, partialOverlay, { answered })).toBe(
      "//:p is answered from another of its runs"
    )

    // `observe()` marks `incomplete: true` when a moved directory contains untouched visible children,
    // and records removed outside paths in `omitted`.
    await writeFileAt(root, "moved/untouched.txt", "preexisting\n")
    const outsideGone = Path.join(await tempDir(), "removed-outside.txt")
    const incompleteObs = ObservedReads.observe(
      ObservedReads.read(
        () => [
          `100 rename("${root}/preexisting", "${root}/moved") = 0`,
          `100 unlink(${JSON.stringify(outsideGone)}) = 0`
        ],
        root
      ),
      { root, ignore: [], startedMs: Infinity }
    )
    if ("refusal" in incompleteObs) throw new Error(incompleteObs.refusal)
    expect(incompleteObs.incomplete).toBe(true)
    expect(incompleteObs.omitted).toEqual([outsideGone])
  })
})

describe("a stored run against what its producers would leave", () => {
  const f = (text: string) => `f:${digestOf(text)}`
  const label = "//:build"

  interface Case {
    readonly disk?: Readonly<{ [path: string]: string | null }>
    readonly record: Partial<ObservedReads.Record>
    readonly entries?: ReadonlyArray<readonly [string, string]>
    readonly stats?: ReadonlyArray<readonly [string, readonly [number, number]]>
    readonly gone?: ReadonlyArray<string>
    readonly omitted?: ReadonlyArray<string>
    /** What the producer left before, when its record is still kept. */
    readonly previous?: ReadonlyArray<readonly [string, string]>
    readonly owner?: string
    readonly ids?: ReadonlyArray<string>
    readonly held?: ReadonlyArray<string> | undefined
    /** Paths whose bytes, or whose status, the host refuses to give. */
    readonly unreadable?: ReadonlyArray<string>
    readonly uninspectable?: ReadonlyArray<string>
    /** A directory another process takes, or empties, once it was looked at this often. */
    readonly taken?: readonly [path: string, looks: number, how: "gone" | "emptied"]
  }

  /** A run after `//:build`, whose record was `before`, held against a build that left `entries`. */
  const verdict = async (given: Case): Promise<string | undefined> => {
    const root = await tempDir()
    for (const [path, text] of Object.entries(given.disk ?? {})) {
      if (text === null) await Fs.mkdir(Path.join(root, path), { recursive: true })
      else await writeFileAt(root, path, text)
    }
    const refused = (paths: ReadonlyArray<string> | undefined, path: string) =>
      paths?.some((name) => Path.join(root, name) === path) === true
    let seen = 0
    const io: ObservedReads.Io = {
      ...posixIo,
      lstat: (path) => {
        if (refused(given.uninspectable, path)) throw Object.assign(new Error("denied"), { code: "EACCES" })
        const [taken, looks, how] = given.taken ?? []
        if (taken !== undefined && Path.join(root, taken) === path && (seen += 1) > looks!) {
          if (how === "gone") throw Object.assign(new Error("gone"), { code: "ENOENT" })
          const stats = posixIo.lstat(path)
          return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, { nlink: 2 })
        }
        return posixIo.lstat(path)
      }
    }
    const ids = new Set(given.ids ?? ["before"])
    const overlay = ObservedOverlay.composeOverlay(
      [{
        label: given.owner ?? label,
        ids,
        manifest: {
          ...buildManifest(archiveA, given.entries ?? [], given.gone, given.omitted),
          ...(given.stats === undefined ? {} : { stats: new Map(given.stats) })
        }
      }],
      new Map(given.previous === undefined ? [] : [[`${label}\0before`, buildManifest(archiveB, given.previous)]])
    )
    expect(overlay).toBeDefined()
    return ObservedReads.changed(
      { reads: [], lists: [], from: [[label, "before"]], ...given.record },
      root,
      (path) => refused(given.unreadable, path) ? "!EACCES" : ObservedReads.measure(path, io),
      io,
      () => ids,
      {},
      undefined,
      undefined,
      (names) => given.held === undefined ? undefined : new Set(names.filter((name) => given.held!.includes(name))),
      undefined,
      overlay
    )
  }

  const holds: ReadonlyArray<readonly [string, Case, string | undefined]> = [
    [
      "a source the producer deletes",
      { disk: { a: "1" }, record: { reads: [["a", f("1")]] }, gone: ["a"] },
      "a is gone"
    ],
    ["a source edited on disk", { disk: { a: "2" }, record: { reads: [["a", f("1")]] } }, "a changed"],
    [
      "a name the run made that the producer deletes",
      { disk: { a: "1" }, record: { reads: [["a", f("1"), "-"]] }, gone: ["a"] },
      undefined
    ],
    ["a name the run made, not there yet", { record: { reads: [["a", f("1"), "-"]] } }, undefined],
    [
      "a name the run made and left",
      { disk: { a: "1" }, record: { reads: [["a", f("1"), "-"]], left: true }, held: [] },
      undefined
    ],
    [
      "a name the run made that is now committed",
      { disk: { a: "1" }, record: { reads: [["a", f("1"), "-"]], left: true, made: ["a"] }, held: ["a"] },
      "a, which the run made, is in the commit now"
    ],
    [
      "a name the run made, with other bytes",
      { disk: { a: "2" }, record: { reads: [["a", f("1"), "-"]], left: true, made: ["b"] }, held: [] },
      "a changed"
    ],
    [
      "a file the run changed, as it found it",
      { disk: { a: "1" }, record: { reads: [["a", f("2"), f("1")]] } },
      undefined
    ],
    ["a file the run changed, edited", { disk: { a: "3" }, record: { reads: [["a", f("2"), f("1")]] } }, "a changed"],
    ["a file the run changed, gone", { record: { reads: [["a", f("2"), f("1")]] } }, "a is gone"]
  ]
  it.each(holds)("reads: %s", async (_name, given, expected) => {
    expect(await verdict(given)).toBe(expected)
  })

  const made: ReadonlyArray<readonly [string, Case, string | undefined]> = [
    ["committed", { record: { made: ["out"] }, held: ["out"] }, "out, which the run made, is in the commit now"],
    [
      "that the producer does not account for",
      { record: { made: ["out"] }, held: [], omitted: ["out"] },
      "out, which the run made, cannot be verified"
    ],
    [
      "where git cannot say and the producer writes",
      { record: { made: ["out"] }, entries: [["out", "d"]] },
      "out, which the run made, is there now"
    ],
    [
      "where git cannot say and the disk has it",
      { disk: { out: "1" }, record: { made: ["out"] } },
      "out, which the run made, is there now"
    ],
    ["where git cannot say and nothing is there", { record: { made: ["out"] } }, undefined],
    ["that nothing touches", { record: { made: ["out"] }, held: [] }, undefined],
    [
      "that the producer makes, unlike before",
      { record: { made: ["out"] }, entries: [["out", "d"]], held: [] },
      "out, which the run made, is there now"
    ],
    [
      "that the producer makes a directory over a file",
      { disk: { out: "1" }, record: { made: ["out"] }, entries: [["out", "d"]], held: [] },
      "out, which the run made, cannot be verified"
    ],
    [
      "in a directory the producer makes as before",
      { record: { made: ["out"], given: [["out", "d", 0]] }, entries: [["out", "d"]], held: [] },
      undefined
    ],
    [
      "in a directory the producer fills as before",
      {
        record: { made: ["out"], given: [["out/x", f("1"), 0]] },
        entries: [["out", "d"], ["out/x", f("1")]],
        held: []
      },
      undefined
    ],
    [
      "over a file of the producer it removed",
      {
        record: { made: ["out"], given: [["out/x", "-", 0, f("1")]] },
        entries: [["out", "d"], ["out/x", f("1")]],
        held: []
      },
      undefined
    ],
    [
      "beside a file of the producer it never found",
      { record: { made: ["out"], given: [["out/x", "-", 0, "-"]] }, entries: [["out", "d"]], held: [] },
      "out, which the run made, is there now"
    ]
  ]
  it.each(made)("made: a name %s", async (_name, given, expected) => {
    expect(await verdict(given)).toBe(expected)
  })

  const left: ReadonlyArray<readonly [string, Case, string | undefined]> = [
    ["no longer written", { record: { given: [["o", f("1"), 0]] } }, "o, which //:build left, is gone"],
    [
      "removed before, written now",
      { record: { given: [["o", "-", 0]] }, entries: [["o", f("1")]] },
      "o now exists"
    ],
    [
      "that the run changed, on disk as it was left",
      { disk: { o: "1" }, record: { given: [["o", f("2"), 0, f("1")]] }, entries: [["o", f("1")]] },
      undefined
    ],
    [
      "that the run changed, edited on disk",
      { disk: { o: "3" }, record: { given: [["o", f("2"), 0, f("1")]] }, entries: [["o", f("1")]] },
      "o, which //:build left, changed"
    ]
  ]
  it.each(left)("given: an output %s", async (_name, given, expected) => {
    expect(await verdict(given)).toBe(expected)
  })

  it.each(["gone", "emptied"] as const)("runs again when a directory is %s as it is counted", async (how) => {
    const refusals = new Set<string>()
    for (let looks = 0;; looks += 1) {
      expect(looks).toBeLessThan(20)
      const answer = await verdict({
        disk: { "src/there": null },
        record: { links: [["src", 3, []]], given: [["src", "d", 0]] },
        entries: [["src", "d"]],
        taken: ["src", looks, how]
      })
      // Every look came before the change.
      if (answer === undefined) break
      refusals.add(answer)
    }
    expect(refusals).toContain("src gained or lost a subdirectory")
  })

  const src = "src gained or lost a subdirectory"
  const added = { links: [["src", 2, [], [["gen", 0]]]] } as const
  const links: ReadonlyArray<readonly [string, Case, string | undefined]> = [
    [
      "the run's own name that the producer omits",
      { disk: { src: null }, record: { links: [["src", 2, ["own"]]] }, omitted: ["src/own"] },
      "src cannot be verified"
    ],
    [
      "a name beside it that the producer omits",
      { disk: { src: null }, record: { links: [["src", 2, []]] }, omitted: ["src/other"] },
      "src cannot be verified"
    ],
    [
      "the run's own name that another producer writes",
      { disk: { src: null }, record: { links: [["src", 2, ["own"]]] }, owner: "//:other", entries: [["src/own", "d"]] },
      src
    ],
    [
      "a directory the producer removes",
      {
        disk: { "src/old": null },
        record: { links: [["src", 2, []]], given: [["src", "d", 0]] },
        entries: [["src", "d"]],
        gone: ["src/old"]
      },
      src
    ],
    [
      "one directory for two the producer writes",
      {
        disk: { "src/old": null },
        record: { links: [["src", 4, []]], given: [["src", "d", 0]] },
        entries: [["src", "d"], ["src/a", "d"], ["src/b", "d"]],
        gone: ["src/old"]
      },
      src
    ],
    [
      "only what the producer has yet to restore",
      {
        disk: { "src/there": null },
        record: { links: [["src", 4, ["own"]]], given: [["src", "d", 0]] },
        entries: [["src", "d"], ["src/file", f("1")], ["src/new", "d"], ["src/own", "d"], ["src/there", "d"]]
      },
      undefined
    ],
    [
      "every directory the producer writes, already there",
      {
        disk: { "src/a": null },
        record: { links: [["src", 3, []]], given: [["src", "d", 0]] },
        entries: [["src", "d"], ["src/a", "d"]]
      },
      undefined
    ],
    [
      "a directory of a producer it did not know",
      {
        disk: { src: null },
        record: { links: [["src", 3, []]], given: [["src", "d", 0]] },
        owner: "//:other",
        entries: [["src/new", "d"]]
      },
      src
    ],
    ["a name the producer no longer writes", { disk: { src: null }, record: added }, "src/gen is gone"],
    [
      "a name on disk that cannot be read",
      { disk: { "src/gen": "1" }, record: added, entries: [["src/gen", f("1")]], unreadable: ["src/gen"] },
      "src/gen is gone"
    ],
    [
      "a file on disk where the producer makes a directory",
      { disk: { "src/gen": "1" }, record: added, entries: [["src/gen", "d"]], gone: ["src/gen"] },
      src
    ]
  ]
  it.each(links)("links: %s", async (_name, given, expected) => {
    expect(await verdict(given)).toBe(expected)
  })

  const again = { disk: { src: null }, ids: ["after"], entries: [["src/gen", "d"]] } as const
  const proofs: ReadonlyArray<readonly [string, Case, string | undefined]> = [
    ["the producer's directory", { ...again, record: { ...added, given: [["src/gen", "d", 0]] } }, undefined],
    [
      "a file of the producer that the run replaced",
      { ...again, record: { ...added, given: [["src/gen", "d", 0, "?"]] } },
      "src/gen, which //:build left, changed"
    ],
    [
      "a listing of it",
      { ...again, record: { ...added, lists: [["src/gen", "", []]] } },
      "src/gen gained or lost an entry"
    ],
    [
      "a file of the producer below it",
      {
        ...again,
        record: { ...added, given: [["src/gen/x", "-", 0], ["src/gen/y", f("1"), 0]] },
        entries: [["src/gen", "d"], ["src/gen/y", f("1")]]
      },
      undefined
    ],
    [
      "a source below it",
      {
        ...again,
        disk: { "src/gen/y": "1" },
        record: { ...added, reads: [["src/gen/x", "-"], ["src/gen/y", f("1")]] }
      },
      undefined
    ],
    ["what the producer left before", { ...again, record: added, previous: [["src/gen", f("1")]] }, src],
    ["nothing", { ...again, record: added }, "src/gen cannot be verified"],
    [
      "nothing, for a file the producer had removed",
      { ...again, record: { ...added, given: [["src/gen", "-", 0, "-"]] }, entries: [], disk: { "src/gen": null } },
      "src/gen now exists"
    ],
    [
      "the producer's file, beside another",
      {
        ...again,
        record: { links: [["src", 2, [], [["gen", 0]]]], given: [["other", f("1"), 0], ["src/gen", f("1"), 0]] },
        entries: [["other", f("1")], ["src/gen", f("1")]]
      },
      undefined
    ],
    [
      "a file of the producer below it, beside another",
      {
        ...again,
        record: { ...added, given: [["other", f("1"), 0], ["src/gen/y", f("1"), 0]] },
        entries: [["other", f("1")], ["src/gen", "d"], ["src/gen/y", f("1")]]
      },
      undefined
    ]
  ]
  it.each(proofs)("links: knows a name was a directory from %s", async (_name, given, expected) => {
    expect(await verdict(given)).toBe(expected)
  })

  const digest = async (disk: Case["disk"], own: ReadonlyArray<string> = []) => {
    const root = await tempDir()
    for (const [path, text] of Object.entries(disk ?? {})) {
      if (text === null) await Fs.mkdir(Path.join(root, path), { recursive: true })
      else await writeFileAt(root, path, text)
    }
    return ObservedReads.listing(Path.join(root, "src"), own, posixIo)!
  }
  const lists: ReadonlyArray<readonly [string, Case, string | undefined]> = [
    ["only the run's own name", { disk: { src: null }, record: { lists: [["src", "", ["own"]]] } }, undefined],
    [
      "a directory the producer leaves as it is on disk",
      { disk: { src: null }, record: { lists: [["src", "", []]], given: [["src", "d", 0]] }, entries: [["src", "d"]] },
      undefined
    ],
    [
      "the run's own name that the producer omits",
      { disk: { src: null }, record: { lists: [["src", "", ["own"]]] }, omitted: ["src/own"] },
      "src cannot be verified"
    ],
    [
      "a name beside it that the producer omits",
      { disk: { src: null }, record: { lists: [["src", "", []]] }, omitted: ["src/other"] },
      "src cannot be verified"
    ],
    [
      "a file the producer removes",
      {
        disk: { "src/old": "1" },
        record: { lists: [["src", "", []]], given: [["src", "d", 0]] },
        entries: [["src", "d"]],
        gone: ["src/old"]
      },
      "src gained or lost an entry"
    ],
    [
      "a name no longer written",
      { disk: { src: null }, record: { lists: [["src", "", [], [["gen", 0, "f"]]]] } },
      "src/gen is gone"
    ],
    [
      "a name that cannot be read",
      { disk: { "src/gen": "1" }, record: { lists: [["src", "", [], [["gen", 0, "f"]]]] }, unreadable: ["src/gen"] },
      "src/gen cannot be inspected"
    ],
    [
      "a directory where the producer writes a file",
      {
        disk: { "src/gen": null },
        record: { lists: [["src", "", [], [["gen", 0, "f"]]]] },
        entries: [["src/gen", f("1")]]
      },
      "src/gen cannot be inspected"
    ],
    [
      "a directory that the producer replaces by a link",
      {
        disk: { "src/gen": null },
        record: { lists: [["src", "", [], [["gen", 0, "l"]]]] },
        entries: [["src/gen", "l:target"]],
        gone: ["src/gen"]
      },
      "src/gen changed type"
    ],
    [
      "a name whose status is refused",
      {
        disk: { "src/gen": "1" },
        record: { lists: [["src", "", [], [["gen", 0, "f"]]]] },
        entries: [["src/gen", f("1")]],
        gone: ["src/gen"],
        uninspectable: ["src/gen"]
      },
      "src/gen cannot be inspected"
    ]
  ]
  it.each(lists)("lists: %s", async (_name, given, expected) => {
    const empty = await digest({ src: null })
    const withDigest = given.record.lists!.map(([path, , ...rest]) => [path, empty, ...rest] as never)
    expect(await verdict({ ...given, record: { ...given.record, lists: withDigest } })).toBe(expected)
  })

  it("lists: a special file by its own kind", async () => {
    const root = await tempDir()
    await Fs.mkdir(Path.join(root, "src"))
    execFileSync("mkfifo", [Path.join(root, "src/pipe")])
    const type = `o:${NodeFs.constants.S_IFIFO}`
    const overlay = ObservedOverlay.composeOverlay([{
      label,
      ids: new Set(["before"]),
      manifest: buildManifest(archiveA, [])
    }])!
    const check = (expected: string) =>
      changedWith(
        {
          reads: [],
          lists: [["src", ObservedReads.listing(Path.join(root, "src"), ["pipe"])!, [], [["pipe", 0, expected]]]],
          from: [[label, "before"]]
        },
        root,
        overlay,
        { answered: () => new Set(["before"]) }
      )
    expect(check(type)).toBeUndefined()
    expect(check("f")).toBe("src/pipe changed type")
  })

  it("stats: refuses a path the producer omits and one it no longer leaves", async () => {
    const stats: ObservedReads.Record["stats"] = [["o", 0o644, 1]]
    expect(await verdict({ record: { stats }, omitted: ["o"] })).toBe("o cannot be verified")
    expect(await verdict({ record: { stats } })).toBe("o cannot be inspected")
  })
})
