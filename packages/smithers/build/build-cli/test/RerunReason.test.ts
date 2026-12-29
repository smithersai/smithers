/**
 * A target that ran again says which input changed.
 *
 * Every case plans and executes real targets with real processes in a
 * temporary workspace, and reads the reason from the target's report row.
 */
import { Smithers as S } from "@smthrs/targets"
import * as Effect from "effect/Effect"
import { mkdirSync } from "node:fs"
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"
import { gzipSync } from "node:zlib"
import { afterEach, describe, expect, it } from "vitest"
import { executeEffect, ExecutionServices, executionServicesLive } from "../src/internal/PackageRunner.ts"
import * as RerunReason from "../src/internal/RerunReason.ts"
import { plan } from "../src/PackageExec.ts"
import { PackageIndex } from "../src/PackageIndex.ts"

const temporary: Array<string> = []
afterEach(async () => {
  for (const root of temporary.splice(0)) await Fs.rm(root, { recursive: true, force: true })
})

const posixIt = it.skipIf(process.platform === "win32")

type Targets = Parameters<typeof S.Package>[0]["targets"]

const fixture = async (first: Targets, files: Readonly<Record<string, string>>) => {
  const root = await Fs.realpath(await Fs.mkdtemp(Path.join(Os.tmpdir(), "smithers-rerun-")))
  temporary.push(root)
  const write = async (name: string, text: string): Promise<void> => {
    await Fs.mkdir(Path.dirname(Path.join(root, name)), { recursive: true })
    await Fs.writeFile(Path.join(root, name), text)
  }
  for (const [name, text] of Object.entries(files)) await write(name, text)
  const logs: Array<string> = []
  /** Runs `names`; answers `[status, reason]` for each, in order. */
  const run = async (
    names: ReadonlyArray<string>,
    { readCache = true, targets = first }: { readonly readCache?: boolean; readonly targets?: Targets } = {}
  ) => {
    const options = {
      index: PackageIndex.make({
        root,
        workspace: S.Workspace("rerun", {
          repository: "git+https://example.invalid/rerun.git",
          cache: S.Cache({ directory: ".flows" }),
          host: S.Host({ bins: ["sh"] })
        }),
        factory: undefined,
        packages: [{ file: "PACKAGE.ts", packagePath: "", value: S.Package({ targets }) }]
      }),
      cacheDirectory: ".flows",
      verb: "auto" as const,
      patterns: names.map((name) => `//:${name}`),
      environment: { PATH: "/usr/bin:/bin" },
      jobs: 1,
      readCache,
      log: (line: string) => {
        logs.push(line)
      }
    }
    const { results } = await Effect.runPromise(
      executeEffect(await plan(options), options).pipe(
        Effect.provideService(ExecutionServices, executionServicesLive)
      )
    )
    return names.map((name) => {
      const row = results.find(({ label }) => label === `//:${name}`)!
      return [row.status, row.notReused]
    })
  }
  return { root, write, run, logs }
}

const check = (shell: string, data: ReadonlyArray<unknown>) =>
  S.Shell.Test({ shell, sandbox: "none", data: data as never })

const pair = {
  invoice: check("grep -q cents lib/money.txt", [S.file("//lib/money.txt")]),
  calendar: check("cat lib/dates.txt", [S.file("//lib/dates.txt")])
}

describe("the reason a target ran again", () => {
  posixIt("names the changed file on the target that reads it and nothing on one that is reused", async () => {
    const { logs, run, write } = await fixture(pair, { "lib/money.txt": "cents\n", "lib/dates.txt": "iso\n" })
    const both = ["invoice", "calendar"]
    expect(await run(both)).toEqual([["ran", undefined], ["ran", undefined]])
    expect(await run(both)).toEqual([["hit", undefined], ["hit", undefined]])
    await write("lib/money.txt", "cents and more\n")
    expect(await run(both)).toEqual([["ran", "lib/money.txt changed"], ["hit", undefined]])
    expect(logs.filter((line) => line.includes("runs again"))).toEqual([
      "//:invoice  runs again: lib/money.txt changed"
    ])
  })

  posixIt("keeps naming the change until a result holds, and compares with the result used last", async () => {
    const { run, write } = await fixture(pair, { "lib/money.txt": "cents\n", "lib/dates.txt": "iso\n" })
    await run(["invoice"])
    await write("lib/money.txt", "broken\n")
    expect(await run(["invoice"])).toEqual([["failed", "lib/money.txt changed"]])
    expect(await run(["invoice"])).toEqual([["failed", "lib/money.txt changed"]])
    await write("lib/money.txt", "cents\n")
    expect(await run(["invoice"])).toEqual([["hit", undefined]])
  })

  posixIt("compares with a replayed result, not with the last one that ran", async () => {
    const targets = { both: check("cat a.txt b.txt", [S.file("//a.txt"), S.file("//b.txt")]) }
    const { run, write } = await fixture(targets, { "a.txt": "1\n", "b.txt": "1\n" })
    await run(["both"])
    await write("a.txt", "2\n")
    await run(["both"])
    await write("a.txt", "1\n")
    expect(await run(["both"])).toEqual([["hit", undefined]])
    await write("b.txt", "2\n")
    expect(await run(["both"])).toEqual([["ran", "b.txt changed"]])
  })

  posixIt("says which files were added and removed, reads through a group, and counts past three", async () => {
    const sources = S.Filegroup({ srcs: [S.glob("//src/**")] })
    const { root, run, write } = await fixture({ sources, test: check("ls src", [sources]) }, {
      "src/a.txt": "a\n",
      "src/b.txt": "b\n"
    })
    await run(["test"])
    await Fs.rm(Path.join(root, "src/a.txt"))
    await write("src/c.txt", "c\n")
    expect(await run(["test"])).toEqual([["ran", "src/a.txt removed, src/c.txt added"]])
    for (const name of ["d", "e", "f", "g", "h"]) await write(`src/${name}.txt`, "new\n")
    expect(await run(["test"])).toEqual([["ran", "src/d.txt added, src/e.txt added, src/f.txt added and 2 more"]])
  })

  posixIt("names a target it waits for, and a changed declaration", async () => {
    const made = S.Shell.Build({
      shell: "mkdir -p out && cat in.txt > out/made.txt",
      outFiles: ["//out/made.txt"],
      sandbox: "none",
      data: [S.file("//in.txt")]
    })
    const { run, write } = await fixture({ made, test: check("cat out/made.txt", [made]) }, { "in.txt": "1\n" })
    await run(["test"])
    await write("in.txt", "2\n")
    expect(await run(["test"])).toEqual([["ran", "//:made changed"]])
    expect(await run(["test"], { targets: { made, test: check("cat < out/made.txt", [made]) } })).toEqual([
      ["ran", "its declaration changed"]
    ])
  })

  posixIt("puts a shard's reason on the row of the suite it was cut from", async () => {
    const suite = S.Shell.Test({
      bin: S.Host.bin("sh"),
      args: ["check.sh"],
      sandbox: "none",
      shards: 2,
      data: [S.file("//check.sh"), S.file("//a.txt")]
    })
    const { run, write } = await fixture({ suite }, { "a.txt": "1\n", "check.sh": "cat a.txt\n" })
    expect(await run(["suite"])).toEqual([["ran", undefined]])
    await write("a.txt", "2\n")
    expect(await run(["suite"])).toEqual([["ran", "a.txt changed"]])
  })

  posixIt("says nothing without reuse, without a stored result, or without a readable record", async () => {
    const never = S.Shell.Build({
      shell: "mkdir -p out && cat a.txt > out/never.txt",
      outFiles: ["//out/never.txt"],
      cache: false,
      sandbox: "none",
      data: [S.file("//a.txt")]
    })
    const { root, run, write } = await fixture({ never, test: check("cat a.txt", [S.file("//a.txt")]) }, {
      "a.txt": "1\n"
    })
    await run(["never", "test"])
    await write("a.txt", "2\n")
    expect(await run(["never", "test"], { readCache: false })).toEqual([["ran", undefined], ["ran", undefined]])
    const records = Path.join(root, ".flows/plan/inputs")
    const [record] = await Fs.readdir(records)
    const damaged = [
      "",
      "not compressed",
      ...["not json", "null", `{"format":"smthrs-last-inputs/0","files":{}}`].map((text) => gzipSync(text))
    ]
    for (const [index, body] of damaged.entries()) {
      await write("a.txt", `damaged ${index}\n`)
      await Fs.writeFile(Path.join(records, record!), Buffer.concat([Buffer.from("key\n"), Buffer.from(body)]))
      expect(await run(["test"])).toEqual([["ran", undefined]])
    }
    // The next result replaced the damaged record, so the next change is named again.
    await write("a.txt", "last\n")
    expect(await run(["test"])).toEqual([["ran", "a.txt changed"]])
  })
})

describe("a kept record", () => {
  it("is written again only for another key, and names each kind of input", async () => {
    const root = await Fs.mkdtemp(Path.join(Os.tmpdir(), "smithers-rerun-"))
    temporary.push(root)
    const measured = (key: string, digest: string, inputs: object = {}): RerunReason.Measured => ({
      label: "//:test",
      key,
      keyMaterial: { body: { mode: "test" }, inputs, layers: [], capabilities: [] },
      sources: () => ({ files: [{ path: "a.txt", digest }], groups: new Set() })
    })
    const file = RerunReason.path(root, ".flows", measured("one", "x"))
    await RerunReason.remember(root, ".flows", measured("one", "aa"))
    const first = await Fs.readFile(file)
    await RerunReason.remember(root, ".flows", {
      ...measured("one", "other"),
      sources: () => {
        throw new Error("an unchanged target collects nothing")
      }
    })
    expect(await Fs.readFile(file)).toEqual(first)
    expect(await RerunReason.explain(root, ".flows", measured("two", "other"))).toBe("a.txt changed")
    for (
      const [inputs, reason] of [
        [{ ambient: { lockfile: "2" } }, "the lockfile changed"],
        [{ toolchain: { tree: { _tag: "InstalledTree", digest: "2" } } }, "an installed package tree changed"],
        [{ ambient: { implementation: "2" } }, "Smithers changed"],
        [{ execution: { environmentDigest: "2" } }, "a tool or environment variable changed"],
        [{ submodules: [{ sha: "2" }] }, "an overlay, submodule or repository changed"],
        [{ unknown: "2" }, undefined]
      ] as const
    ) expect(await RerunReason.explain(root, ".flows", measured("two", "aa", inputs))).toBe(reason)
    expect((await Fs.readdir(Path.dirname(file))).length).toBe(1)
  })

  posixIt("never fails a run when the cache directory cannot hold one", async () => {
    const { run, write } = await fixture({ test: check("cat a.txt", [S.file("//a.txt")]) }, {
      "a.txt": "1\n",
      ".flows/plan/inputs": "a file where the records belong\n"
    })
    expect(await run(["test"])).toEqual([["ran", undefined]])
    await write("a.txt", "2\n")
    expect(await run(["test"])).toEqual([["ran", undefined]])
    expect(await run(["test"])).toEqual([["hit", undefined]])
  })

  it("is not left half written when it cannot be put in place", async () => {
    const root = await Fs.mkdtemp(Path.join(Os.tmpdir(), "smithers-rerun-"))
    temporary.push(root)
    const measured: RerunReason.Measured = {
      label: "//:test",
      key: "one",
      keyMaterial: { body: {}, inputs: {}, layers: [], capabilities: [] },
      sources: () => {
        // The new record is written beside this and cannot be renamed over it.
        mkdirSync(RerunReason.path(root, ".flows", measured))
        return { files: [], groups: new Set() }
      }
    }
    await expect(RerunReason.remember(root, ".flows", measured)).rejects.toThrow()
    expect((await Fs.readdir(Path.join(root, ".flows/plan/inputs"))).filter((name) => name.endsWith(".tmp"))).toEqual(
      []
    )
  })
})
