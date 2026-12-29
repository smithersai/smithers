/** An archive in sections: how its members stand, where the sections start, and that they unpack to the same tree. */
import { spawnSync } from "node:child_process"
import * as NodeFs from "node:fs"
import * as Fs from "node:fs/promises"
import * as Os from "node:os"
import * as Path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import * as ArchiveSections from "../src/internal/ArchiveSections.ts"

const temporary: Array<string> = []
afterEach(async () => {
  for (const root of temporary.splice(0)) await Fs.rm(root, { recursive: true, force: true })
})

/** GNU tar says where each member starts; another tar makes an archive without sections. */
const gnuIt = it.skipIf(!spawnSync("tar", ["--version"], { encoding: "utf8" }).stdout?.includes("GNU tar"))

/** What `lstat` answers of a made-up file: its size, and the file it is where it has more than one name. */
const file = (size = 1, inode = 0, links = 1, mode = 0o100644): NodeFs.Stats =>
  ({ size, ino: inode, dev: 1, nlink: links, mode, isDirectory: () => (mode & 0o170000) === 0o040000 }) as NodeFs.Stats
const directory = (mode = 0o755) => file(0, 0, 2, 0o040000 | mode)
const many = (count: number) => Array.from({ length: count }, (_, index) => `d/f${String(index).padStart(5, "0")}`)

describe("an archive in sections", () => {
  it("holds its directories first, then its files in three runs, each file with several names in one", () => {
    const names = ["d", ...many(3_000)]
    const links = new Set(["d/f00003", "d/f02998"])
    const arranged = ArchiveSections.arrange(
      names,
      (name) => name === "d" ? directory() : links.has(name) ? file(1, 7, 2) : file()
    )!
    expect(arranged.firsts).toEqual([0, 1, 1_002, 2_002])
    expect(arranged.names.slice(0, 2)).toEqual(["d", "d/f00000"])
    expect([...arranged.names].sort()).toEqual(names)
    // The second name of the file is in the run of the first.
    expect(arranged.names.indexOf("d/f02998")).toBeLessThan(1_002)
    // A run holds as much as another, whatever the size of its files: the first file is most of the archive.
    const heavy = ArchiveSections.arrange(
      names,
      (name) => name === "d" ? directory() : file(name === "d/f00000" ? 3e9 : 1)
    )
    expect(heavy!.firsts).toEqual([0, 1, 2])
  })

  it("has none where there are few files, no directory or one that cannot be written in, or a name is gone", () => {
    const names = ["d", ...many(3_000)]
    const plain = (name: string) => name === "d" ? directory() : file()
    expect(ArchiveSections.arrange(names.slice(0, 2_000), plain)).toBeUndefined()
    expect(ArchiveSections.arrange(names, () => directory())).toBeUndefined()
    expect(ArchiveSections.arrange(names.slice(1), plain)).toBeUndefined()
    expect(ArchiveSections.arrange(names, (name) => name === "d" ? directory(0o555) : file())).toBeUndefined()
    expect(ArchiveSections.arrange(names, (name) => name === "d/f00009" ? undefined : plain(name))).toBeUndefined()
  })

  it("starts where tar said each section's first member does, and nowhere else", () => {
    const arranged = { names: ["d", "d/a", "d/b"], firsts: [0, 1, 2] }
    expect(ArchiveSections.starts(arranged, "block 0: d/\nblock 3: d/a\nblock 9: d/b\n")).toEqual([0, 3, 9])
    expect(ArchiveSections.starts(arranged, "block 0: d/\nblock 3: d/a\n")).toBeUndefined()
    expect(ArchiveSections.starts(arranged, "d/\nd/a\nd/b\n")).toBeUndefined()
    // What is kept beside an archive is held to the archive's size and to the order of its sections.
    expect(ArchiveSections.startsOf([0, 3, 9], 9 * 512 + 1)).toEqual([0, 3, 9])
    for (
      const kept of [undefined, "0", [0], [1, 3], [0, 3, 3], [0, 9, 3], [0, "3"], [0, 1.5], [0, 3, 10], [0, 1, 2, 3, 4]]
    ) {
      expect([kept, ArchiveSections.startsOf(kept, 9 * 512 + 1)]).toEqual([kept, undefined])
    }
  })

  gnuIt("lists and unpacks to the tree the archive was made of, from its sections or from its start", async () => {
    const root = await Fs.mkdtemp(Path.join(Os.tmpdir(), "smithers-sections-"))
    temporary.push(root)
    const from = Path.join(root, "from")
    const machine = Path.join(root, "machine")
    await Fs.mkdir(Path.join(from, "d", "deep"), { recursive: true })
    await Fs.mkdir(Path.join(machine, "home"), { recursive: true })
    await Fs.writeFile(Path.join(machine, "home", "note"), "of the machine\n")
    for (const [index, name] of many(2_100).entries()) {
      NodeFs.writeFileSync(Path.join(from, name), `${index}\n`, { mode: index === 5 ? 0o755 : 0o644 })
    }
    await Fs.link(Path.join(from, "d", "f00001"), Path.join(from, "d", "deep", "same"))
    await Fs.symlink("../f00002", Path.join(from, "d", "deep", "link"))
    await Fs.writeFile(Path.join(from, "d", "deep", "naïve\nname"), "odd\n")
    const names = ["d", "d/deep", "d/deep/link", "d/deep/naïve\nname", "d/deep/same", ...many(2_100)]
    const arranged = ArchiveSections.arrange(names, (name) => NodeFs.lstatSync(Path.join(from, name)))!
    const stem = Path.join(root, "kept")
    await Fs.writeFile(`${stem}.list`, arranged.names.map((name) => `${name}\0`).join(""))
    const tar = (...argv: ReadonlyArray<string>) => spawnSync("tar", argv, { encoding: "utf8" })
    const made = tar(
      ...["--format=posix", "-C", from, "--no-recursion", "--null", "-T", `${stem}.list`, "-vRcf", `${stem}.tar`]
    )
    expect(made.status).toBe(0)
    expect(tar("--format=posix", "-C", machine, "-cf", `${stem}.machine.tar`, "home").status).toBe(0)
    const starts = ArchiveSections.starts(arranged, made.stdout)!
    expect(starts).toHaveLength(4)
    const planted = Path.join(root, "planted")
    await Fs.mkdir(planted)
    for (const name of ["dd", "head", "cat", "rm", "tar"]) {
      await Fs.writeFile(Path.join(planted, name), "#!/bin/sh\nexit 9\n", { mode: 0o755 })
    }
    // Another build that unpacks the same archive found that it could not read it. That is its own answer.
    const others = ["kept.broken", "kept.broken.1"]
    for (const name of others) await Fs.writeFile(Path.join(root, name), "")
    const scriptIn = (path: string, text: string, ...argv: ReadonlyArray<string>) =>
      spawnSync("/bin/sh", ["-c", text, "sh", "tar", stem, ...argv], {
        encoding: "utf8",
        cwd: planted,
        env: { ...process.env, PATH: path }
      })
    // A step's own PATH may hold none of the system's programs.
    const script = (text: string, ...argv: ReadonlyArray<string>) => scriptIn("/nowhere", text, ...argv)
    const tree = (at: string) =>
      names.map((name) => {
        const stats = NodeFs.lstatSync(Path.join(at, name), { bigint: true })
        const held = stats.isDirectory() ? "" : stats.isSymbolicLink()
          ? NodeFs.readlinkSync(Path.join(at, name))
          : NodeFs.readFileSync(Path.join(at, name), "utf8")
        // A directory holds its own time too: the order in which a step wrote its files and directories is kept.
        return [name, stats.mode, stats.mtimeNs, stats.isDirectory() ? 0n : stats.nlink, held]
      })
    const listed = script(ArchiveSections.listing, ...starts.map(String))
    expect([listed.status, listed.stderr]).toEqual([0, ""])
    expect(await Fs.readFile(`${stem}.names`, "utf8")).toBe(tar("-tf", `${stem}.tar`).stdout)
    expect(await Fs.readFile(`${stem}.machine.names`, "utf8")).toBe("home/\nhome/note\n")
    expect((await Fs.readdir(root)).filter((name) => name.includes(".names."))).toEqual([])
    // An empty PATH does not find the programs in the directory the script runs in.
    for (const [index, [given, path]] of ([[starts, "/nowhere"], [starts, ""], [[0], ""]] as const).entries()) {
      const into = Path.join(root, `into${index}`)
      const home = Path.join(root, `machine${index}`)
      for (const at of [into, home]) await Fs.mkdir(at)
      const unpacked = scriptIn(path, ArchiveSections.unpacking, into, home, ...given.map(String))
      expect([unpacked.status, unpacked.stderr]).toEqual([0, ""])
      expect(tree(into)).toEqual(tree(from))
      expect(await Fs.readFile(Path.join(home, "home", "note"), "utf8")).toBe("of the machine\n")
    }
    // A section that starts inside a file, an archive cut short, one that is gone, and a machine's archive that is
    // gone each fail. A tar takes an empty pipe for an empty archive, so the read must say that it failed.
    const spoiled = Path.join(root, "spoiled")
    await Fs.mkdir(spoiled)
    const fails = (given: ReadonlyArray<number>) => [
      script(ArchiveSections.listing, ...given.map(String)).status,
      script(ArchiveSections.unpacking, spoiled, "", ...given.map(String)).status
    ]
    expect(fails([0, starts[1]! + 1, ...starts.slice(2)])).not.toContain(0)
    await Fs.truncate(`${stem}.tar`, starts[3]! * 512 + 700)
    expect(fails(starts)).not.toContain(0)
    await Fs.rm(`${stem}.tar`)
    expect(fails(starts)).not.toContain(0)
    expect((await Fs.readdir(root)).filter((name) => name.includes(".broken")).sort()).toEqual(others)
    await Fs.rm(`${stem}.machine.tar`)
    expect(script(ArchiveSections.unpacking, spoiled, spoiled, "0").status).not.toBe(0)
  })
})
