import { createHash } from "node:crypto"
import * as Fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import * as ObservedReads from "../src/internal/ObservedReads.ts"

const root = "/workspace"
const read = (lines: ReadonlyArray<string>, quiet: ReadonlyArray<string> = []) =>
  ObservedReads.read(() => lines, root, quiet)
const header = "100 +++ smthrs-observe 1 +++"
const seal = "100 +++ complete +++"
const temporary: Array<string> = []
const directory = () => {
  const path = Fs.mkdtempSync(join(tmpdir(), "observed-parser-"))
  temporary.push(path)
  return path
}
afterEach(() => {
  for (const path of temporary.splice(0)) Fs.rmSync(path, { recursive: true, force: true })
})

it("tracks symlinks moved with their parent or exchanged with another name", () => {
  const trace = read([
    "100 mkdir(\"old\", 0777) = 0",
    "100 symlink(\"input\", \"old/link\") = 0",
    "100 rename(\"old\", \"new\") = 0",
    "100 symlink(\"other\", \"right\") = 0",
    "100 renameat2(AT_FDCWD, \"new/link\", AT_FDCWD, \"right\", RENAME_EXCHANGE) = 0",
    "100 rename(\"right\", \"final\") = 0"
  ])
  expect(trace.refusals).toEqual([])
  expect(trace.exchanged).toEqual([["/workspace/new/link", "/workspace/right"]])
  expect(trace.plainMade?.has("/workspace/final")).toBe(false)
  expect(trace.changed).toEqual(
    new Set([
      "/workspace/old",
      "/workspace/old/link",
      "/workspace/new",
      "/workspace/new/link",
      "/workspace/right",
      "/workspace/final"
    ])
  )
})

it("refuses foreign process paths in a sealed trace", () => {
  const trace = read([
    header,
    "100 newfstatat(AT_FDCWD, \"/proc/99999/cwd/data\", 0x1, 0) = 0",
    "100 newfstatat(AT_FDCWD, \"/proc/100/task/99998/cwd/data\", 0x1, 0) = 0",
    "100 newfstatat(AT_FDCWD, \"/proc/100/cwd/data\", 0x1, 0) = 0",
    seal
  ])
  expect(trace.refusals).toEqual([
    "it named /proc/99999/cwd/data, a file of a process outside the run",
    "it named /proc/100/task/99998/cwd/data, a file of a process outside the run"
  ])
  expect([...trace.found.keys()]).toEqual(["/proc/100/cwd/data"])
})

it("refuses a foreign process path named from an open descriptor of /proc", () => {
  const trace = read([header, "100 newfstatat(3</proc>, \"99999/cwd/data\", 0x1, 0) = 0", seal])
  expect(trace.refusals).toEqual(["it named /proc/99999/cwd/data, a file of a process outside the run"])
  expect(trace.found.size).toBe(0)
})

it("follows a link of the run only where its text says where it leads", () => {
  const stat = (path: string) => `100 newfstatat(AT_FDCWD, "${path}", {st_mode=S_IFREG|0644}, 0) = 0`
  const trace = read([
    "100 mkdir(\"made\", 0777) = 0",
    "100 symlink(\"../src\", \"made/known\") = 0",
    // Leaves a directory the run did not make, which may itself be a link.
    "100 symlink(\"../../src\", \"made/above\") = 0",
    "100 symlink(\"/\", \"made/top\") = 0",
    stat("made/known/a"),
    stat("made/above/b"),
    stat("made/top/c")
  ])
  expect(trace.refusals).toEqual([])
  expect([...trace.found.keys()]).toEqual([
    "/workspace/src/a",
    "/workspace/made/above/b",
    "/workspace/made/top/c"
  ])
})

it("refuses a rename between directories the trace does not name", () => {
  const trace = read(["100 renameat(3, \"a\", 4, \"b\") = 0"])
  expect(trace.refusals).toEqual([
    "its trace does not say which directory \"a\" was read from",
    "its trace does not say which directory \"b\" was read from"
  ])
  expect(trace.changed.size).toBe(0)
})

it("refuses an overlapping directory change and a relative read by threads that share cwd", () => {
  const trace = read([
    "100 clone(child_stack=NULL, flags=CLONE_FS|CLONE_THREAD|CLONE_SIGHAND|CLONE_VM) = 101",
    "100 chdir(\"/other\" <unfinished ...>",
    "101 openat(AT_FDCWD, \"input\", O_RDONLY) = 3</workspace/input>",
    "100 <... chdir resumed>) = 0"
  ])
  expect(trace.refusals).toEqual([
    "a thread changed its process's working directory while another thread named a path from it, so which " +
    "directory that path was in cannot be known"
  ])
})

it("requires the preimage for a resolved truncate of a file the step did not create", () => {
  const trace = read([
    "100 openat2(AT_FDCWD, \"existing\", {flags=O_WRONLY|O_TRUNC, resolve=RESOLVE_BENEATH}, 24) = 3</workspace/existing>",
    "100 openat(AT_FDCWD, \"created\", O_WRONLY|O_CREAT|O_EXCL, 0666) = 4</workspace/created>",
    "100 openat2(AT_FDCWD, \"created\", {flags=O_WRONLY|O_TRUNC, resolve=RESOLVE_BENEATH}, 24) = 5</workspace/created>"
  ])
  expect(trace.refusals).toEqual([])
  expect([...trace.required ?? []]).toEqual([["/workspace/existing", 1]])
  expect([...trace.made.keys()]).toEqual(["/workspace/created"])
})

it("omits quiet reads and does not claim an interrupted bind", () => {
  const trace = read([
    "100 execve(\"/bin/probe\", [\"probe\", \"--quiet-probe\"], 0x1) = 0",
    "100 openat(AT_FDCWD, \"probe-input\", O_RDONLY) = 3</workspace/probe-input>",
    "100 bind(4, {sa_family=AF_UNIX, sun_path=\"/workspace/socket\"}, 32) = ?"
  ], ["--quiet-probe"])
  expect(trace.refusals).toEqual([])
  expect(trace.found.size).toBe(0)
  expect(trace.bound?.size).toBe(0)
  expect(trace.made.size).toBe(0)
})

it("finds set-ID files by stat when there is no rights helper", () => {
  const dir = directory()
  const plain = join(dir, "plain")
  const elevated = join(dir, "elevated")
  Fs.writeFileSync(plain, "")
  Fs.writeFileSync(elevated, "")
  Fs.chmodSync(elevated, 0o2755)
  expect(ObservedReads.askingRights([plain, elevated, dir, join(dir, "missing")], false)).toEqual([elevated])
  expect(ObservedReads.askingRights([elevated], join(dir, "missing-supervisor"))).toEqual([elevated])
  expect(ObservedReads.observer({ platform: "linux", supervisor: join(dir, "missing"), executable: () => undefined }))
    .toEqual({ reason: "smthrs-observe cannot run here, and strace is not installed" })
})

it("marks a run on the filesystem clock and only recognizes a complete trace", () => {
  const file = join(directory(), "trace")
  expect(ObservedReads.whole(file)).toBe(false)
  const before = ObservedReads.markStart(file, 0)
  expect(ObservedReads.markStart(file)).toBeGreaterThanOrEqual(before)
  expect(ObservedReads.whole(file)).toBe(false)
  Fs.writeFileSync(file, `${seal}\n`)
  expect(ObservedReads.whole(file)).toBe(true)
})

it("uses strace's unversioned recorder key when strace is explicitly selected", async () => {
  vi.resetModules()
  vi.stubEnv(ObservedReads.recorderVariable, "strace")
  try {
    const fresh = await import("../src/internal/ObservedReads.ts")
    expect(fresh.recorder()).toBe("strace")
    expect(fresh.recorderKey()).toEqual({})
  } finally {
    vi.unstubAllEnvs()
  }
})

const bundledObserver = ObservedReads.supervisorPath(process.platform, process.arch, {})
it.skipIf(bundledObserver === undefined)(
  "keys the selected native recorder by the bytes of the installed binary",
  async () => {
    vi.resetModules()
    vi.stubEnv(ObservedReads.recorderVariable, "smthrs-observe")
    try {
      const fresh = await import("../src/internal/ObservedReads.ts")
      const digest = createHash("sha256").update(Fs.readFileSync(bundledObserver!)).digest("hex")
      expect(fresh.recorderKey()).toEqual({ recorder: `smthrs-observe:${digest}` })
    } finally {
      vi.unstubAllEnvs()
    }
  }
)

it("rejects a kept checkpoint when the recorder never acknowledges its flush", async () => {
  const path = join(directory(), "trace")
  Fs.writeFileSync(`${path}.kept`, "")
  const kept = ObservedReads.keptStep("//:server", undefined, root, path, true)
  expect(await kept.flush()).toBe(false)
})

it("reports an unreadable step trace with its filesystem diagnostic", () => {
  const path = join(directory(), "trace")
  const kept = ObservedReads.keptStep("//:server", undefined, root, path, false)
  const missing = ObservedReads.servedBy(kept.step, () => [], root)
  expect(missing.refusals).toContain("the recorder's step trace could not be read (ENOENT)")
  Fs.writeFileSync(path, "partial")
  const sealed = ObservedReads.keptStep("//:server", undefined, root, path, true)
  const truncated = ObservedReads.servedBy(sealed.step, () => [], root)
  expect(truncated.refusals).toContain("the recorder's step trace could not be read (trace ends inside a line)")
})

it("carries only newly seen rights and outside connections after a kept checkpoint", () => {
  const connect = (port: number) =>
    `100 connect(3, {sa_family=AF_INET, sin_port=htons(${port}), sin_addr=inet_addr("127.0.0.1")}, 16) = 0`
  const step = () => [header, "100 +++ rights: /bin/first +++", connect(12340), seal]
  const after = () => [
    "100 +++ rights: /bin/first +++",
    "100 +++ rights: /bin/second +++",
    connect(12341),
    "100 chmod(\"/workspace/file\", 0644) = 0",
    "100 utimensat(AT_FDCWD, \"/workspace/file\", NULL, 0) = 0",
    "100 renameat2(AT_FDCWD, \"left\", AT_FDCWD, \"right\", RENAME_EXCHANGE) = 0"
  ]
  const served = ObservedReads.servedBy(step, after, root)
  expect(served.outside).toEqual(["it reached a program outside the run on local port 12341"])
  expect(served.rights).toEqual(["/bin/second"])
  expect(served.meta).toEqual(new Set(["/workspace/file"]))
  expect(served.exchanged).toEqual([["/workspace/left", "/workspace/right"]])
  const merged = ObservedReads.withServed(read(step()), [served])
  expect(merged.rights).toEqual(["/bin/first", "/bin/second"])
  expect(merged.exchanged).toEqual(served.exchanged)
  expect(merged.meta).toEqual(served.meta)
})

it("does not record a failed quiet probe's write as an input", () => {
  const trace = read([
    "100 execve(\"/bin/probe\", [\"probe\", \"--quiet-probe\"], 0x1) = 0",
    "100 unlink(\"input\") = -1 EACCES (Permission denied)"
  ], ["--quiet-probe"])
  expect(trace.refusals).toEqual([])
  expect(trace.unfollowed).toBeUndefined()
  expect(trace.found.size).toBe(0)
})

it("defaults omitted path flags when a tracer ended before printing the full call", () => {
  const trace = read([
    "100 utimensat(AT_FDCWD, \"times\", NULL <detached ...>",
    "100 fchmodat2(AT_FDCWD, \"mode\", 0644 <detached ...>",
    "101 unlinkat(AT_FDCWD, \"/workspace/old\" <detached ...>"
  ])
  expect(trace.refusals).toEqual([])
  expect(trace.meta).toBeUndefined()
  expect(trace.unlinked).toBeUndefined()
  expect(trace.changed).toEqual(new Set(["/workspace/mode", "/workspace/old"]))
})

it("preserves descriptor-directory evidence from a kept strace continuation", () => {
  const step = () => ["100 openat(AT_FDCWD, \"data\", O_RDONLY|O_DIRECTORY) = 3</workspace/data>"]
  const after = () => ["100 openat(AT_FDCWD, \"/proc/self/fd/3/x\", O_RDONLY) = 4</workspace/data/x>"]
  const served = ObservedReads.servedBy(step, after, root)
  const reached = [["/proc/self/fd/3/x", "/workspace/data/x", "/workspace/data/x"]]
  expect(served.refusals).toEqual([])
  expect(served.reached).toEqual(reached)
  const { exclusive, required, outside, ...ordinary } = read(step())
  expect([exclusive?.size, required?.size, outside]).toEqual([0, 0, []])
  const merged = ObservedReads.withServed(ordinary, [served, ordinary])
  expect(merged.reached).toEqual(reached)
  expect(merged.outside).toEqual([])
  expect(merged.exclusive?.size).toBe(0)
  expect(merged.required?.size).toBe(0)
})

it("reports the real paths written by an observed step", () => {
  const dir = directory()
  const startedMs = ObservedReads.markStart(join(dir, "start"))
  const output = join(dir, "output")
  Fs.writeFileSync(output, "created\n")
  const trace = ObservedReads.read(() => [
    `100 openat(AT_FDCWD, "${output}", O_WRONLY|O_CREAT|O_EXCL, 0666) = 3<${output}>`
  ], dir)
  const observed = ObservedReads.observe(trace, { root: dir, ignore: [], startedMs })
  expect(observed).not.toHaveProperty("refusal")
  const real = Fs.realpathSync(output)
  expect(ObservedReads.wrote(observed)).toEqual({ made: new Set([real]), touched: new Set([real]) })
})

it("recognizes frozen lockfile installs through manager aliases", () => {
  expect(ObservedReads.lockedInstall([])).toBe(false)
  expect(ObservedReads.lockedInstall(["yarnpkg", "install", "--immutable"])).toBe(true)
  expect(ObservedReads.lockedInstall(["yarnpkg", "install"])).toBe(false)
  expect(ObservedReads.lockedInstall(["pip3", "install", "--require-hashes"])).toBe(true)
  expect(ObservedReads.lockedInstall(["pip3", "install"])).toBe(false)
})

it("keeps empty-directory evidence only for the trace that removed it without listing it", () => {
  const trace = read([
    "100 unlink(\"file\") = 0",
    "100 rmdir(\"empty\") = 0",
    "100 openat(AT_FDCWD, \"listed\", O_RDONLY|O_DIRECTORY) = 3</workspace/listed>",
    "100 getdents64(3</workspace/listed>, [], 32768) = 0",
    "100 unlinkat(AT_FDCWD, \"listed\", AT_REMOVEDIR) = 0"
  ])
  expect(trace.refusals).toEqual([])
  expect(trace.unlinked).toEqual(new Set(["/workspace/file"]))
  expect(trace.removedEmpty).toEqual(new Set(["/workspace/empty"]))
  expect([...trace.listed.keys()]).toEqual(["/workspace/listed"])
  expect(ObservedReads.withServed(trace, []).removedEmpty).toEqual(trace.removedEmpty)
  const continuation = ObservedReads.servedBy(
    () => ["100 openat(AT_FDCWD, \"input\", O_RDONLY) = 3</workspace/input>"],
    () => ["100 mkdir(\"empty\", 0777) = 0"],
    root
  )
  expect(ObservedReads.withServed(trace, [continuation]).removedEmpty).toBeUndefined()
})

it("knows the directory a manager works in, and which command lines pin nothing", () => {
  const pins = (...argv: ReadonlyArray<string>) => ObservedReads.lockedBuild(argv, root)?.pins[0]
  expect(pins("go", "-C", "tools", "build")).toBe("go.sum")
  expect(pins("cargo", "-C", "tools", "build")).toBe("Cargo.lock")
  expect(pins("vp", "--dir", "web", "install")).toBe("pnpm-lock.yaml")
  expect(pins("yarn", "--cwd", "web", "install")).toBe("yarn.lock")
  expect(pins("bun", "--cwd", "web", "install")).toBe("bun.lock")
  expect(pins("bun", "i")).toBe("bun.lock")
  expect(pins("bun", "add")).toBeUndefined()
  // A wrapper before a program that is never installed as a script.
  expect(pins("env", "cargo", "build")).toBeUndefined()
  expect(pins("env", "deno", "check", "a.ts")).toBeUndefined()
  expect(pins("python3", "-m")).toBeUndefined()
  expect(pins("deno")).toBeUndefined()
  expect(pins("deno", "--unknown", "check")).toBeUndefined()
  expect(pins("deno", "check", "a.ts", "&&", "deno", "run", "b.ts")).toBeUndefined()
  // Words after `--` are the program's own.
  expect(pins("deno", "check", "a.ts", "--", "--no-lock")).toBe("deno.lock")
  expect(pins("deno", "check", "--no-lock", "a.ts")).toBeUndefined()
})

it("looks for the lockfile in an absolute directory the tool was given, also through a resolved open", () => {
  const build = "100 execve(\"/usr/bin/go\", [\"go\", \"-C\", \"/other/web\", \"build\"], 0x1) = 0"
  const connect = "100 connect(3<socket:[9]>, {sa_family=AF_INET, sin_port=htons(443), " +
    "sin_addr=inet_addr(\"104.16.4.34\")}, 16) = 0"
  const open = "100 openat2(AT_FDCWD, \"/other/web/go.sum\", {flags=O_RDONLY, resolve=RESOLVE_NO_MAGICLINKS}, 24)" +
    " = 3</other/web/go.sum>"
  expect(read([build, open, connect]).refusals).toEqual([])
  expect(read([build, connect]).refusals).toHaveLength(1)
})

it("reads nothing from a resolved open without a path, and what a truncated name held before", () => {
  const trace = read([
    "100 openat2(AT_FDCWD, NULL, {flags=O_RDONLY, resolve=RESOLVE_BENEATH}, 24) = -1 EFAULT (Bad address)",
    "100 openat(AT_FDCWD, \"out\", O_RDONLY) = -1 ENOENT (No such file or directory)",
    "100 openat2(AT_FDCWD, \"out\", {flags=O_RDWR|O_CREAT|O_TRUNC, mode=0666, resolve=RESOLVE_BENEATH}, 24) = 3</workspace/out>"
  ])
  expect(trace.refusals).toEqual([])
  expect(trace.changed.has("/workspace/out")).toBe(true)
})

it("refuses a resumed call whose beginning names no call", () => {
  expect(read(["100 [cut <unfinished ...>", "100 <... read resumed>\"\", 1) = 0"]).refusals)
    .toEqual([expect.stringContaining("its trace resumes read on another call")])
})

it("ends a step's lines where every call open at its last line has ended", () => {
  const dir = directory()
  // Every byte strace writes by name, and one it writes by number.
  const file = join(dir, "a\"\\\n\t\r\v\f\u0001b")
  const status = `100 openat(AT_FDCWD, "${dir}/a\\"\\\\\\n\\t\\r\\v\\f\\001b.status", O_WRONLY|O_CREAT, 0666) = 3`
  const length = (...lines: ReadonlyArray<string>) => {
    Fs.writeFileSync(file, lines.map((line) => `${line}\n`).join(""))
    return ObservedReads.stepLength(file)
  }
  const bytes = (...lines: ReadonlyArray<string>) => lines.join("\n").length + 1
  const later = "300 openat(AT_FDCWD, \"later\", O_RDONLY) = 3"
  const held = (pid: number) => `${pid} read(3 <unfinished ...>`
  expect(length(status, later)).toBe(bytes(status))
  for (
    const end of [
      "200 +++ exited with 0 +++",
      "200 +++ killed by SIGKILL +++",
      "200 ???( <detached ...>",
      "200 <... ??? resumed>",
      "200 <... read resumed>\"\", 1) = 0",
      "200 +++ superseded by execve in pid 201 +++"
    ]
  ) {
    expect([end, length(held(200), status, end, later)]).toEqual([end, bytes(held(200), status, end)])
  }
  // The leader takes over the call its thread had open, and ends it.
  const superseded = "200 +++ superseded by execve in pid 201 +++"
  const resumed = "200 <... execve resumed>) = 0"
  expect(length(held(201), status, superseded, resumed, later))
    .toBe(bytes(held(201), status, superseded, resumed))
})

it("finds the last whole line however far back it ends, and refuses a path it cannot open", () => {
  const dir = directory()
  const file = join(dir, "trace")
  const long = "x".repeat(70 * 1024)
  const length = (text: string) => {
    Fs.writeFileSync(file, text)
    return ObservedReads.wholeLength(file)
  }
  expect(length("")).toBe(0)
  expect(length(long)).toBe(0)
  expect(length(`first\n${long}`)).toBe(6)
  for (const measureLength of [ObservedReads.wholeLength, ObservedReads.stepLength]) {
    expect(() => measureLength(join(file, "below"))).toThrow(expect.objectContaining({ code: "ENOTDIR" }))
    expect(measureLength(join(dir, "missing"))).toBe(0)
  }
})

it("leaves out the status of a path it was told to ignore and of the kernel's own files", () => {
  const dir = Fs.realpathSync(directory())
  Fs.mkdirSync(join(dir, "ignored"))
  Fs.writeFileSync(join(dir, "ignored/a"), "a")
  Fs.writeFileSync(join(dir, "b"), "b")
  const stat = (path: string) => `100 newfstatat(AT_FDCWD, "${path}", {st_mode=S_IFREG|0644}, AT_SYMLINK_NOFOLLOW) = 0`
  const list = `100 getdents64(3<${dir}>, 0x55 /* 4 entries */, 32768) = 100`
  const lines = [stat("/proc/self/status"), stat("ignored/a"), stat("b"), list]
  const observed = ObservedReads.observe(ObservedReads.read(() => lines, dir), {
    root: dir,
    ignore: [join(dir, "ignored")],
    startedMs: Infinity
  })
  if ("refusal" in observed) throw new Error(observed.refusal)
  expect(observed.record.stats?.map(([path]) => path)).toEqual(["b"])
  expect(observed.record.lists).toEqual([[".", ObservedReads.listing(dir, ["ignored"]), ["ignored"]]])
})

it("keeps no directory whose names it cannot list again", () => {
  const dir = Fs.realpathSync(directory())
  Fs.mkdirSync(join(dir, "out"))
  const observed = ObservedReads.observe(ObservedReads.read(() => ["100 mkdir(\"out\", 0777) = 0"], dir), {
    root: dir,
    ignore: [],
    startedMs: Infinity,
    io: {
      ...ObservedReads.defaultIo,
      readdir: (path) => {
        if (path === join(dir, "out")) throw Object.assign(new Error("denied"), { code: "EACCES" })
        return ObservedReads.defaultIo.readdir(path)
      }
    }
  })
  expect(observed).toMatchObject({ incomplete: true })
})

it("records nothing for a directory the run removed among the kernel's own files", () => {
  const dir = Fs.realpathSync(directory())
  const observed = (lines: ReadonlyArray<string>) => {
    const result = ObservedReads.observe(ObservedReads.read(() => lines, dir), {
      root: dir,
      ignore: [],
      startedMs: Infinity
    })
    if ("refusal" in result) throw new Error(result.refusal)
    return result
  }
  const own = ["100 mkdir(\"out\", 0777) = 0", "100 rmdir(\"out\") = 0"]
  expect(observed([...own, "100 rmdir(\"/dev/gone\") = 0"])).toEqual(observed(own))
})
