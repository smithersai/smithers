/**
 * The recorded compiler observations that decide whether stored TypeScript evidence still holds, over real
 * trees in a temporary directory. A wrong "unchanged" serves a stale module graph.
 */
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as NodePath from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { type Input, record, unchanged } from "../src/internal/CompilerInputs.ts"
import { write as writeUnder } from "./helpers/WriteFile.ts"

type Kind = Input["kind"]
type Case = readonly [kind: Kind, name: string, path: string, act: () => Promise<unknown>]

let parent: string
let root: string
const at = (path: string) => NodePath.join(root, path)
const write = (path: string, text: string) => writeUnder(root, path, text)
const link = (target: string, path: string) => Fs.symlink(target, at(path), "dir")
const directory = async (path: string) => {
  await Fs.rm(at(path), { force: true })
  await Fs.mkdir(at(path))
}
const holds = (inputs: ReadonlyArray<Input>) => unchanged(root, inputs)
const observed = (...observations: ReadonlyArray<readonly [Kind, string]>) => {
  const recorder = record(root)
  for (const [kind, path] of observations) recorder.observe(at(path), kind)
  return recorder.snapshot()
}

beforeEach(async () => {
  parent = await Fs.realpath(await Fs.mkdtemp(NodePath.join(Os.tmpdir(), "smthrs-inputs-")))
  root = NodePath.join(parent, "workspace")
  await write("src/a.ts", "one")
  await write("src/b.ts", "one")
  await write("src/nested/c.ts", "one")
})

afterEach(() => Fs.rm(parent, { recursive: true, force: true }))

describe("a recorded observation", () => {
  it.each<Case>([
    ["read", "a rewrite of the same bytes", "src/a.ts", () => write("src/a.ts", "one")],
    ["read", "an edit to another file", "src/a.ts", () => write("src/b.ts", "two")],
    ["probe", "another name appearing", "src/gone.ts", () => write("src/new.ts", "")],
    ["probe", "an edit to the file in its way", "src/a.ts/index.ts", () => write("src/a.ts", "two")],
    ["list", "a new grandchild", "src", () => write("src/nested/d.ts", "")]
  ])("of kind %s survives %s", async (kind, _, path, act) => {
    const inputs = observed([kind, path])
    expect(holds(inputs)).toBe(true)
    await act()
    expect(holds(inputs)).toBe(true)
  })

  it.each<Case>([
    ["read", "the file's deletion", "src/a.ts", () => Fs.rm(at("src/a.ts"))],
    ["probe", "the found file's deletion", "src/a.ts", () => Fs.rm(at("src/a.ts"))],
    ["probe", "the missing file appearing", "src/gone.ts", () => write("src/gone.ts", "")],
    ["list", "a new child", "src", () => write("src/d.ts", "")],
    ["list", "a removed child", "src", () => Fs.rm(at("src/a.ts"))],
    ["list", "a new link among its children", "src", () => link("nested", "src/link")],
    ["list", "a new child of the root", "", () => write("ambient.d.ts", "")],
    ["list", "the missing directory appearing empty", "types", () => directory("types")]
  ])("of kind %s ends with %s", async (kind, _, path, act) => {
    const inputs = observed([kind, path])
    expect(holds(inputs)).toBe(true)
    await act()
    expect(holds(inputs)).toBe(false)
  })

  it.each<Kind>(["read", "probe"])("of kind %s ends when a link moves to an identical tree", async (kind) => {
    await write("one/index.ts", "same")
    await write("two/index.ts", "same")
    await link("one", "current")
    const inputs = observed([kind, "current/index.ts"])
    expect(holds(inputs)).toBe(true)
    await Fs.rm(at("current"))
    await link("two", "current")
    expect(holds(inputs)).toBe(false)
  })
})

describe("a recorded pass", () => {
  it("keeps the read of a file it probed first, so an edit still ends it", async () => {
    const inputs = observed(["probe", "src/a.ts"], ["read", "src/a.ts"])
    expect(inputs.map(({ kind, path }) => [kind, path])).toEqual([["probe", "src/a.ts"], ["read", "src/a.ts"]])
    await write("src/a.ts", "two")
    expect(holds(inputs)).toBe(false)
  })

  it("vouches for the first read of a file that changes during the pass", async () => {
    const recorder = record(root)
    recorder.observe(at("src/a.ts"), "read")
    await write("src/a.ts", "two")
    recorder.observe(at("src/a.ts"), "read")
    expect(holds(recorder.snapshot())).toBe(false)
    await write("src/a.ts", "one")
    expect(holds(recorder.snapshot())).toBe(true)
  })

  it("is never valid when it recorded nothing", () => {
    expect(observed()).toEqual([])
    expect(holds([])).toBe(false)
  })

  it("keeps a read of exactly 8 MiB", async () => {
    await Fs.writeFile(at("big.ts"), Buffer.alloc(8 * 1024 * 1024))
    expect(holds(observed(["read", "big.ts"]))).toBe(true)
  })
})
