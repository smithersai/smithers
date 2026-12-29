/**
 * How a worktree gets its files without a second copy on disk.
 *
 * Four strategies cover every host. `clone` is APFS clonefile, `reflink` is
 * the same idea on Btrfs, XFS and bcachefs, `overlay` is a Linux overlay
 * mount over a read-only base, and `copy` is what plain Git does. The first
 * three share blocks until a file is written. `copy` always works, so a host
 * that supports nothing else still gets a correct worktree.
 *
 * @since 1.0.0
 */

import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import * as Fs from "node:fs/promises"
import { basename, dirname, join } from "node:path"

/** How the files of one worktree are stored.
 * @category models
 * @since 1.0.0
 */
export type Strategy = "clone" | "reflink" | "overlay" | "copy"

/** One child process.
 * @category models
 * @since 1.0.0
 */
export interface RunOptions {
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly input?: string | undefined
}

/** The parts of the machine a test replaces.
 * @category models
 * @since 1.0.0
 */
export interface Host {
  readonly platform: NodeJS.Platform
  /** Whether this process may call mount(2). */
  readonly root: boolean
  readonly home: string
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly run: (file: string, args: ReadonlyArray<string>, options?: RunOptions) => Promise<Buffer>
  /** The kernel's mount table, in the format of /proc/self/mountinfo. */
  readonly mounts: () => Promise<string>
  /** The type and device of the volume that holds a path. */
  readonly volume: (path: string) => Promise<{ readonly type: number; readonly device: number }>
}

/** A child process that failed, with what it wrote to stderr.
 * @category errors
 * @since 1.0.0
 */
export class CommandFailed extends Error {
  readonly missing: boolean
  constructor(file: string, stderr: string, cause: Error & { readonly code?: unknown }) {
    const said = stderr.trim().split("\n").filter((line) => !line.startsWith("Preparing worktree"))
    super(said.length > 0 && said[0] !== "" ? said.join("\n") : `${file}: ${cause.message}`, { cause })
    this.missing = cause.code === "ENOENT"
  }
}

const maxBuffer = 1024 * 1024 * 1024
// A clone of a very large tree or a lazy fetch may take minutes. Nothing here
// waits for a person, so a process that runs longer is stuck.
const timeout = 15 * 60 * 1000

/** The machine this process runs on.
 * @category constructors
 * @since 1.0.0
 */
export const nodeHost = (environment: Readonly<Record<string, string | undefined>>, home: string): Host => ({
  platform: process.platform,
  root: process.platform === "linux" && process.getuid?.() === 0,
  home,
  environment,
  run: (file, args, options = {}) =>
    new Promise((resolve, reject) => {
      const child = execFile(file, [...args], {
        cwd: options.cwd,
        env: { ...(options.env ?? environment) },
        encoding: "buffer",
        maxBuffer,
        timeout,
        killSignal: "SIGKILL"
      }, (error, stdout, stderr) => {
        if (error === null) resolve(stdout)
        else reject(new CommandFailed(file, stderr.toString(), error))
      })
      // A child that exits before it reads its input closes the pipe.
      child.stdin?.on("error", () => {})
      child.stdin?.end(options.input)
    }),
  mounts: async () => process.platform === "linux" ? Fs.readFile("/proc/self/mountinfo", "utf8") : "",
  volume: async (path) => ({ type: (await Fs.statfs(path)).type, device: (await Fs.stat(path)).dev })
})

/** Whether a path exists, without following it.
 * @category getters
 * @since 1.0.0
 */
export const present = (path: string): Promise<boolean> => Fs.lstat(path).then(() => true, () => false)

/** Remove a file or tree that this module owns.
 * @category destructors
 * @since 1.0.0
 */
export const discard = (path: string): Promise<void> => Fs.rm(path, { recursive: true, force: true, maxRetries: 3 })

type Pair = readonly [from: string, to: string]

// clonefile(2) takes a whole directory in one call. `cp -c` calls it once for
// each file, which took 24 s instead of 1.2 s for 28,800 files. Node has no
// binding for it, and macOS ships Perl.
const clonefile = `local $/ = "\\0"; my @p = <STDIN>; chomp @p;
while (@p) { my ($s, $d) = splice(@p, 0, 2);
  syscall(462, -2, $s, -2, $d, 1) == 0 or die "clonefile $s: $!\\n" }`

// These run inside the new folder. When Smithers is killed, that is how the
// next command sees that one of them still writes there.
const clone = async (host: Host, cwd: string, pairs: ReadonlyArray<Pair>): Promise<void> => {
  try {
    await host.run("/usr/bin/perl", ["-e", clonefile], { cwd, input: pairs.flat().join("\0") })
  } catch {
    // No Perl, or one path that cannot be cloned whole. cp clones what it can
    // and copies the rest.
    for (const [from, to] of pairs) {
      await discard(to)
      await host.run("/bin/cp", ["-cRp", from, to], { cwd })
    }
  }
}

const reflink = async (host: Host, cwd: string, pairs: ReadonlyArray<Pair>): Promise<void> => {
  for (const [from, to] of pairs) await host.run("cp", ["-a", "--reflink=always", from, to], { cwd })
}

/** Reproduce the entries of a directory inside another one that exists.
 * @category constructors
 * @since 1.0.0
 */
export const reproduceInto = async (
  host: Host,
  strategy: "clone" | "reflink",
  from: string,
  to: string
): Promise<void> => {
  const pairs = (await Fs.readdir(from)).map((name) => [join(from, name), join(to, name)] as const)
  // A commit may hold no file at all.
  if (pairs.length > 0) await (strategy === "clone" ? clone(host, to, pairs) : reflink(host, to, pairs))
}

const unescape = (field: string): string =>
  field.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)))

/** Whether an overlay is mounted at exactly this path.
 * @category getters
 * @since 1.0.0
 */
export const mounted = async (host: Host, path: string): Promise<boolean> => {
  // Mountinfo escapes bytes, and Node decoded the file as UTF-8 already.
  const lines = (await host.mounts()).split("\n")
  return lines.some((line) => {
    const fields = line.split(" ")
    return fields[4] !== undefined && unescape(fields[4]) === path && line.includes(" - overlay ")
  })
}

/** The layers of one overlay worktree.
 * @category models
 * @since 1.0.0
 */
export interface Layers {
  /** The read-only checkout below the edits. */
  readonly lower: string
  /** Holds `upper`, which has every edit, and `work`, which the kernel uses. */
  readonly directory: string
}

/** Mount an overlay worktree.
 * @category constructors
 * @since 1.0.0
 */
export const mount = async (host: Host, path: string, layers: Layers): Promise<void> => {
  const mountWith = (index: "on" | "off") =>
    host.run("mount", [
      "-t",
      "overlay",
      "smithers-worktree",
      "-o",
      [
        `lowerdir=${layers.lower}`,
        `upperdir=${join(layers.directory, "upper")}`,
        `workdir=${join(layers.directory, "work")}`,
        // Without redirect_dir a rename of a committed folder fails with EXDEV.
        "redirect_dir=on",
        `index=${index}`,
        "metacopy=off"
      ].join(","),
      path
    ])
  try {
    // With an index the kernel refuses to mount the same edits twice, such as
    // from another container. Two mounts of them would corrupt both.
    await mountWith("on")
  } catch (cause) {
    // It also refuses edits whose shared checkout was copied or restored from
    // a backup, since the files are new ones. Their content is the same.
    if (!/stale/i.test((cause as Error).message)) throw cause
    await mountWith("off")
  }
}

/** Unmount an overlay worktree. Fails while a program uses it, unless forced.
 * @category destructors
 * @since 1.0.0
 */
export const unmount = async (host: Host, path: string, force = false): Promise<void> => {
  // Lazy: the path is free at once, and programs inside keep what they opened.
  await host.run("umount", force ? ["-l", path] : [path])
}

/** The strategy a pair of directories supports, and why.
 * @category models
 * @since 1.0.0
 */
export interface Capability {
  readonly strategy: Strategy
  readonly reason: string
}

const apfs = 26

const appleCapability = async (host: Host, state: string, location: string): Promise<Capability> => {
  const [here, there] = await Promise.all([host.volume(state), host.volume(location)])
  if (here.type !== apfs) return { strategy: "copy", reason: "This volume is not APFS, so files are copied." }
  return here.device === there.device
    ? { strategy: "clone", reason: "APFS clones share blocks until a file changes." }
    : { strategy: "copy", reason: "Worktrees are on another volume than the repository, so files are copied." }
}

const reflinks = async (host: Host, scratch: string, location: string): Promise<boolean> => {
  const from = join(scratch, "probe")
  const to = join(location, `.probe-${basename(scratch)}`)
  await Fs.writeFile(from, "x".repeat(8192))
  try {
    await host.run("cp", ["--reflink=always", from, to])
    return true
  } catch {
    return false
  } finally {
    await discard(to)
  }
}

// A kernel with overlay support still refuses it where the upper directory is
// itself an overlay, as in many Docker containers. Only a mount shows that.
const overlays = async (host: Host, scratch: string): Promise<boolean> => {
  const at = (name: string) => join(scratch, name)
  if (/[:,\\]/.test(scratch)) return false
  await Promise.all(
    ["lower/folder", "layers/upper", "layers/work", "view"].map((name) => Fs.mkdir(at(name), { recursive: true }))
  )
  try {
    await mount(host, at("view"), { lower: at("lower"), directory: at("layers") })
  } catch {
    return false
  }
  try {
    await Fs.rename(join(at("view"), "folder"), join(at("view"), "renamed"))
    return true
  } catch {
    return false
  } finally {
    await unmount(host, at("view"))
  }
}

/**
 * Find the cheapest strategy by trying it. `scratch` is an empty directory
 * beside the shared bases.
 *
 * @category getters
 * @since 1.0.0
 */
export const capability = async (host: Host, scratch: string, location: string): Promise<Capability> => {
  if (host.platform === "darwin") return appleCapability(host, scratch, location)
  if (host.platform === "linux") {
    if (await reflinks(host, scratch, location)) {
      return { strategy: "reflink", reason: "Reflinks share blocks until a file changes." }
    }
    if (host.root && await overlays(host, scratch)) {
      return { strategy: "overlay", reason: "An overlay mount stores only the files that change." }
    }
    return {
      strategy: "copy",
      reason: host.root
        ? "This filesystem has no reflinks and refuses overlay mounts, so files are copied."
        : "This filesystem has no reflinks, and overlay mounts need root, so files are copied."
    }
  }
  return { strategy: "copy", reason: `Files are copied on ${host.platform}.` }
}

/** Whether one strategy works between a pair of directories.
 * @category getters
 * @since 1.0.0
 */
export const supports = async (
  host: Host,
  strategy: Strategy,
  scratch: string,
  location: string
): Promise<boolean> => {
  if (strategy === "copy") return true
  if (strategy === "clone") {
    return host.platform === "darwin" && (await appleCapability(host, scratch, location)).strategy === "clone"
  }
  if (host.platform !== "linux") return false
  return strategy === "reflink" ? reflinks(host, scratch, location) : host.root && await overlays(host, scratch)
}

const u32 = (value: number | bigint): number => Number(BigInt.asUintN(32, BigInt(value)))

/**
 * Record the size and times of files known to equal their index entries, so
 * that the first `git status` reads no file. Git would otherwise hash the
 * whole tree again. Returns `undefined` for a layout this does not know, and
 * Git then hashes as usual.
 *
 * @category constructors
 * @since 1.0.0
 */
export const freshIndex = async (index: Buffer, root: string, hashBytes: number): Promise<Buffer | undefined> => {
  const version = index.length > 12 && index.toString("latin1", 0, 4) === "DIRC" ? index.readUInt32BE(4) : 0
  if (version !== 2 && version !== 3) return undefined
  const out = Buffer.from(index)
  const entries: Array<readonly [offset: number, path: string]> = []
  let at = 12
  for (let left = index.readUInt32BE(8); left > 0; left--) {
    const flags = at + 40 + hashBytes
    const name = flags + 2 + ((index.readUInt16BE(flags) & 0x4000) === 0 ? 0 : 2)
    const end = index.indexOf(0, name)
    entries.push([at, index.toString("utf8", name, end)])
    // Entries are padded with one to eight NULs to a multiple of eight.
    at += Math.floor((end - at + 8) / 8) * 8
  }
  for (let from = 0; from < entries.length; from += 256) {
    await Promise.all(
      entries.slice(from, from + 256).map(async ([offset, path]) => {
        const stat = await Fs.lstat(join(root, path), { bigint: true }).catch(() => undefined)
        // A submodule is a folder. Git compares its commit, not its times.
        if (stat === undefined || stat.isDirectory()) return
        const fields = [
          stat.ctimeNs / 1_000_000_000n,
          stat.ctimeNs % 1_000_000_000n,
          stat.mtimeNs / 1_000_000_000n,
          stat.mtimeNs % 1_000_000_000n,
          stat.dev,
          stat.ino
        ]
        fields.forEach((field, position) => out.writeUInt32BE(u32(field), offset + position * 4))
        out.writeUInt32BE(u32(stat.uid), offset + 28)
        out.writeUInt32BE(u32(stat.gid), offset + 32)
        out.writeUInt32BE(u32(stat.size), offset + 36)
      })
    )
  }
  const body = out.subarray(0, out.length - hashBytes)
  createHash(hashBytes === 20 ? "sha1" : "sha256").update(body).digest().copy(out, body.length)
  return out
}

/** A process and its working directory.
 * @category models
 * @since 1.0.0
 */
export interface Process {
  readonly pid: number
  readonly directory: string
}

/** Every other process this user may see, with its working directory.
 * @category getters
 * @since 1.0.0
 */
export const processes = async (host: Host): Promise<ReadonlyArray<Process>> => {
  const found: Array<Process> = []
  if (host.platform === "darwin") {
    // lsof exits 1 when it cannot read one process, and still lists the rest.
    const listed = await host.run("/bin/sh", ["-c", "/usr/sbin/lsof -a -d cwd -Fpn 2>/dev/null || true"])
    let pid = 0
    for (const line of listed.toString().split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1))
      else if (line.startsWith("n")) found.push({ pid, directory: line.slice(1) })
    }
  } else {
    const pids = (await Fs.readdir("/proc").catch(() => [])).filter((name) => /^\d+$/.test(name))
    await Promise.all(pids.map(async (pid) => {
      const directory = await Fs.readlink(`/proc/${pid}/cwd`).catch(() => undefined)
      if (directory !== undefined) found.push({ pid: Number(pid), directory })
    }))
  }
  return found.filter(({ pid }) => pid !== process.pid)
}

/** The closest directory that exists, for a permission check.
 * @category getters
 * @since 1.0.0
 */
export const existingParent = (path: string): string => existsSync(path) ? path : existingParent(dirname(path))
