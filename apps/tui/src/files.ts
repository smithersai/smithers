import * as Log from "./log.ts"
/**
 * The files `@` offers: tracked and untracked-but-not-ignored files from git,
 * else `rg --files`, which also honors `.gitignore`. Both print raw
 * NUL-terminated paths, so a name with a newline or non-ASCII bytes arrives
 * exactly as it is on disk. Read again at most once every few seconds so a
 * file the agent just wrote shows up.
 */
import { execFile } from "node:child_process"
import { lstat, opendir, realpath } from "node:fs/promises"
import { dirname, join } from "node:path"

const maxFiles = 20_000
const freshMs = 5_000

/**
 * NUL-separated paths. A name that is not valid UTF-8 is dropped: its decoded
 * string would name a different file. Unmerged entries repeat in git's list.
 */
export const parse = (stdout: Buffer): Array<string> => {
  const paths = new Set<string>()
  let start = 0
  for (
    let end = stdout.indexOf(0);
    end >= 0 && paths.size < maxFiles;
    start = end + 1, end = stdout.indexOf(0, start)
  ) {
    const bytes = stdout.subarray(start, end)
    const path = bytes.toString("utf8")
    if (path !== "" && Buffer.from(path, "utf8").equals(bytes)) paths.add(path)
  }
  return [...paths]
}

const run = (
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
  timeout: number
): Promise<Array<string> | undefined> =>
  new Promise((resolve) => {
    execFile(
      command,
      args,
      { cwd, encoding: "buffer", timeout, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => {
        if (error) Log.write(`files.${command}`, error)
        // An installed rg can legitimately return no matches. Never second-guess
        // its filters or undo a timeout by starting another search.
        if (command === "rg" && error && error.code !== "ENOENT") return resolve([])
        resolve(error ? undefined : parse(stdout))
      }
    )
  })

// On a fresh machine a folder of sample files may have neither Git nor ripgrep.
// Stay in that folder and leave repositories and ignore rules to the tools.
// Like rg, only apply Git ignore rules inside a repository. A global ~/.gitignore
// does not turn every folder under home into a repository.
const markers = [".git", ".jj", ".ignore", ".rgignore"]

const plainFolder = async (cwd: string): Promise<Array<string>> => {
  try {
    const root = await realpath(cwd)
    for (let dir = root;; dir = dirname(dir)) {
      const marked = await Promise.all(
        markers.map((name) =>
          lstat(join(dir, name)).then(() => true, (error: NodeJS.ErrnoException) => error.code !== "ENOENT")
        )
      )
      if (marked.includes(true)) return []
      if (dirname(dir) === dir) break
    }
    const paths: Array<string> = []
    let checked = 0
    for await (const entry of await opendir(root)) {
      if (++checked > maxFiles) break
      if (entry.isFile() && !entry.name.startsWith(".") && !entry.name.includes("\uFFFD")) paths.push(entry.name)
    }
    return paths
  } catch {
    return []
  }
}

export const list = async (cwd: string, timeoutMs = 2_000): Promise<ReadonlyArray<string>> =>
  await run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd, timeoutMs) ??
    await run("rg", ["--files", "--null"], cwd, timeoutMs) ?? await plainFolder(cwd)

/** `list`, cached for a few seconds. */
export const lister = (
  cwd: string,
  now: () => number = Date.now,
  changed: () => void = () => {}
): () => ReadonlyArray<string> => {
  let cached: ReadonlyArray<string> = []
  let readAt = -Infinity
  let loading = false
  return () => {
    if (!loading && now() - readAt > freshMs) {
      loading = true
      void list(cwd).then((files) => {
        cached = files
        readAt = now()
        loading = false
        changed()
      })
    }
    return cached
  }
}
