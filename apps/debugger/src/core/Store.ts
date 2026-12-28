/**
 * The debugger's files: scripts with every saved revision, skills, the index
 * of runs started here, and the UI switch. One directory, plain files, so a
 * restart reads back exactly what was written. One process writes it at a
 * time, and it never writes over a file it could not read.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"

export interface RevisionRecord {
  readonly revision: number
  readonly digest: string
  readonly savedAt: string
  readonly note: string | null
  readonly description: string | null
}

export interface ScriptRecord {
  readonly id: string
  readonly revisions: ReadonlyArray<RevisionRecord>
}

export interface RunRecord {
  readonly runId: string
  readonly scriptId: string
  readonly revision: number
  readonly startedAt: string
  readonly skill: string | null
  readonly retryOf: string | null
}

export interface SkillRevision {
  readonly revision: number
  readonly savedAt: string
  readonly description: string
  readonly scriptId: string
  readonly scriptRevision: number | null
}

export interface SkillRecord {
  readonly name: string
  readonly revisions: ReadonlyArray<SkillRevision>
}

export interface Config {
  readonly ui: boolean
}

/** A refusal a caller can act on: `data_refused`, `data_in_use` or `data_unreadable`. */
export class StoreError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code

/** The names in a directory; none when it does not exist. */
const entriesOf = (directory: string): ReadonlyArray<fs.Dirent> => {
  try {
    return fs.readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    if (codeOf(error) === "ENOENT") return []
    throw error
  }
}

/** Writes through a unique sibling temporary file, so concurrent writes and crashes never corrupt the target. */
const writeAtomic = (file: string, text: string, mode = 0o666): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  fs.writeFileSync(temporary, text, { mode })
  fs.renameSync(temporary, file)
}

const writeJson = (file: string, value: unknown): void => writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`)

export const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex")

const baseTsconfig = {
  compilerOptions: {
    target: "ES2022",
    module: "NodeNext",
    moduleResolution: "NodeNext",
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: []
  }
}

/** The packages a saved script resolves, linked from this app's install. */
const linked = ["effect", "vibelang", "vibelang-runtime", "@smthrs/flow", "@smthrs/plan"] as const

/** Names a data directory in its `package.json`, so another project's directory is never taken for one. */
const dataName = "smithers-debugger-data"

/**
 * Refuses a directory that holds something else. `--data` pointed at a project
 * would otherwise replace its `package.json` and its installed packages.
 */
const refuseForeign = (root: string): void => {
  let names: ReadonlyArray<string>
  try {
    // A debugger starting beside this one may be half way through writing the marker.
    names = entriesOf(root).map((entry) => entry.name).filter((name) => !/^package\.json\..+\.tmp$/.test(name))
  } catch (error) {
    throw new StoreError("data_refused", `${root} cannot be used as a data directory (${codeOf(error) ?? "error"})`)
  }
  if (names.length === 0) return
  let owner: unknown
  try {
    owner = (JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { readonly name?: unknown } | null)?.name
  } catch {
    owner = undefined
  }
  if (owner !== dataName) {
    throw new StoreError("data_refused", `${root} holds files that are not a debugger's. Use a new or empty directory`)
  }
}

/** SQLite's "database is locked". */
const busy = 5

/**
 * Takes the directory for this process. The operating system drops the lock
 * with the process, so a crash never leaves one behind.
 */
const lock = (root: string, holder: string): DatabaseSync => {
  const database = new DatabaseSync(path.join(root, "lock.db"))
  const holderFile = path.join(root, "holder")
  try {
    database.exec("BEGIN EXCLUSIVE")
  } catch (error) {
    database.close()
    if ((error as { readonly errcode?: number }).errcode !== busy) throw error
    let current = "another process"
    try {
      current = fs.readFileSync(holderFile, "utf8").trim() || current
    } catch {
      // The holder has not written its name yet.
    }
    throw new StoreError("data_in_use", `${root} is in use by ${current}`)
  }
  writeAtomic(holderFile, `${holder}\n`)
  return database
}

const tokenPattern = /^[A-Za-z0-9_-]{32,}$/

/** The token a client of the debugger on `root` sends, or `undefined` when this user cannot read it. */
export const readToken = (root: string): string | undefined => {
  try {
    const token = fs.readFileSync(path.join(root, "token"), "utf8").trim()
    return tokenPattern.test(token) ? token : undefined
  } catch {
    return undefined
  }
}

/** Links the packages a script resolves. Only a link is ever replaced. */
const linkPackages = (root: string): void => {
  const installed = fileURLToPath(new URL("../../node_modules", import.meta.url))
  for (const name of linked) {
    const target = fs.realpathSync(path.join(installed, name))
    const link = path.join(root, "node_modules", name)
    fs.mkdirSync(path.dirname(link), { recursive: true })
    try {
      if (fs.readlinkSync(link) === target) continue
    } catch (error) {
      if (codeOf(error) !== "ENOENT") throw new StoreError("data_refused", `${link} is not a link this debugger made. Remove it and start again`)
    }
    fs.rmSync(link, { force: true })
    fs.symlinkSync(target, link)
  }
}

export interface OpenOptions {
  /** Reads what is there and writes nothing, so it needs no lock and works beside a running debugger. */
  readonly readOnly?: boolean
  /** Who holds the directory, for the process that finds it in use. */
  readonly holder?: string
}

export interface Store {
  readonly root: string
  /** What a client sends to prove it can read this directory. Empty when read-only. */
  readonly token: string
  readonly engineFile: string
  readonly workspace: string
  readonly scriptFile: (id: string, revision: number) => string
  readonly scripts: () => ReadonlyArray<ScriptRecord>
  readonly script: (id: string) => ScriptRecord | undefined
  readonly source: (id: string, revision: number) => string | undefined
  /** Writes the next revision's files and returns its number. Not recorded until `commitRevision`. */
  readonly stageRevision: (id: string, text: string) => number
  readonly commitRevision: (id: string, record: RevisionRecord) => void
  readonly discardRevision: (id: string, revision: number) => void
  readonly runs: () => ReadonlyArray<RunRecord>
  readonly run: (runId: string) => RunRecord | undefined
  readonly recordRun: (record: RunRecord) => void
  readonly removeRun: (runId: string) => void
  readonly skills: () => ReadonlyArray<SkillRecord>
  readonly skill: (name: string) => SkillRecord | undefined
  readonly skillText: (name: string, revision: number) => string | undefined
  readonly saveSkill: (name: string, text: string, revision: Omit<SkillRevision, "revision" | "savedAt">) => SkillRevision
  readonly removeSkill: (name: string) => boolean
  readonly config: () => Config
  readonly setConfig: (config: Config) => void
  /** Lets another process take the directory. */
  readonly close: () => void
}

/**
 * A name that becomes one path segment. Ids, skill names and run ids all reach
 * the file system, so every accessor refuses anything that could leave its
 * directory before it builds a path.
 */
const segment = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/

export class UnsafeName extends Error {
  readonly code = "invalid_name"
}

const safe = (name: string): string => {
  if (typeof name !== "string" || !segment.test(name)) throw new UnsafeName("That name is not one this debugger stores")
  return name
}

/** The first number past every recorded revision and every one on disk, so no earlier text is ever replaced. */
const nextRevision = (recorded: number | undefined, directory: string, pattern: RegExp): number =>
  Math.max(recorded ?? 0, ...entriesOf(directory).map((entry) => Number(pattern.exec(entry.name)?.[1] ?? 0))) + 1

export const open = (root: string, options: OpenOptions = {}): Store => {
  const scriptsDir = path.join(root, "scripts")
  const runsDir = path.join(root, "runs")
  const skillsDir = path.join(root, "skills")
  const workspace = path.join(root, "workspace")
  let held: DatabaseSync | undefined
  let token = ""
  refuseForeign(root)
  if (options.readOnly !== true) {
    // Inputs and results are the user's own: no other account reads them.
    fs.mkdirSync(root, { recursive: true, mode: 0o700 })
    // The marker comes first, so a crash while opening leaves a directory the next start accepts.
    if (!fs.existsSync(path.join(root, "package.json"))) writeJson(path.join(root, "package.json"), { name: dataName, private: true, type: "module" })
    fs.chmodSync(root, 0o700)
    held = lock(root, options.holder ?? `process ${process.pid}`)
    try {
      for (const directory of [scriptsDir, runsDir, skillsDir, workspace]) fs.mkdirSync(directory, { recursive: true })
      writeJson(path.join(root, "tsconfig.base.json"), baseTsconfig)
      linkPackages(root)
      token = readToken(root) ?? randomBytes(32).toString("base64url")
      if (readToken(root) === undefined) writeAtomic(path.join(root, "token"), `${token}\n`, 0o600)
    } catch (error) {
      held.close()
      throw error
    }
  }

  /**
   * One JSON record, or `undefined` when there is none. A record that is there
   * but cannot be read is an error: taking it for absent would let the next
   * save replace the history it holds.
   */
  const readJson = <A>(file: string): A | undefined => {
    const unreadable = (reason: string) =>
      new StoreError("data_unreadable", `${path.relative(root, file)} in the data directory cannot be read (${reason}). Restore it or remove it`)
    let text: string
    try {
      text = fs.readFileSync(file, "utf8")
    } catch (error) {
      if (codeOf(error) === "ENOENT") return undefined
      throw unreadable(codeOf(error) ?? "error")
    }
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      throw unreadable("not JSON")
    }
    if (typeof value !== "object" || value === null) throw unreadable("not a record")
    return value as A
  }

  const reported = new Set<string>()
  /** A record for a list: one that cannot be read is reported once to the operator and left out, so it never hides the rest. */
  const readable = <A>(read: () => A | undefined): A | undefined => {
    try {
      return read()
    } catch (error) {
      if (!(error instanceof StoreError)) throw error
      if (!reported.has(error.message)) process.stderr.write(`smithers-debugger: ${error.message}\n`)
      reported.add(error.message)
      return undefined
    }
  }

  const metaFile = (id: string) => path.join(scriptsDir, safe(id), "meta.json")
  const revisionDir = (id: string, revision: number) => {
    if (!Number.isSafeInteger(revision) || revision < 1) throw new UnsafeName("A revision is a positive whole number")
    return path.join(scriptsDir, safe(id), `r${revision}`)
  }
  const scriptFile = (id: string, revision: number) => path.join(revisionDir(id, revision), "flow.vibe")
  const script = (id: string) => readJson<ScriptRecord>(metaFile(id))
  const names = (directory: string) =>
    entriesOf(directory).filter((entry) => entry.isDirectory() && segment.test(entry.name)).map((entry) => entry.name).sort()
  const skillDir = (name: string) => path.join(skillsDir, safe(name))
  const skillMeta = (name: string) => path.join(skillDir(name), "meta.json")
  const runFile = (runId: string) => path.join(runsDir, `${safe(runId)}.json`)
  const skill = (name: string) => readJson<SkillRecord>(skillMeta(name))
  const configFile = path.join(root, "config.json")

  // Read once: this process is the only writer, and the UI asks for the list every second.
  let index: Map<string, RunRecord> | undefined
  const runIndex = () =>
    index ??= new Map(entriesOf(runsDir).flatMap((entry) => {
      const runId = entry.name.replace(/\.json$/, "")
      if (runId === entry.name || !segment.test(runId)) return []
      const record = readable(() => readJson<RunRecord>(runFile(runId)))
      return record === undefined ? [] : [[runId, record] as const]
    }))

  return {
    root,
    token,
    engineFile: path.join(root, "engine.db"),
    workspace,
    scriptFile,
    scripts: () => names(scriptsDir).flatMap((id) => readable(() => script(id)) ?? []),
    script,
    source: (id, revision) => {
      const file = scriptFile(id, revision)
      try {
        return fs.readFileSync(file, "utf8")
      } catch {
        return undefined
      }
    },
    stageRevision: (id, text) => {
      const revision = nextRevision(script(id)?.revisions.at(-1)?.revision, path.join(scriptsDir, safe(id)), /^r(\d+)$/)
      const directory = revisionDir(id, revision)
      fs.mkdirSync(path.dirname(directory), { recursive: true })
      fs.mkdirSync(directory)
      fs.writeFileSync(path.join(directory, "flow.vibe"), text)
      writeJson(path.join(directory, "tsconfig.json"), { extends: "../../../tsconfig.base.json", include: ["flow.vibe"] })
      return revision
    },
    commitRevision: (id, record) => writeJson(metaFile(id), { id, revisions: [...(script(id)?.revisions ?? []), record] }),
    discardRevision: (id, revision) => fs.rmSync(revisionDir(id, revision), { force: true, recursive: true }),
    runs: () => [...runIndex().values()].sort((left, right) => right.startedAt.localeCompare(left.startedAt)),
    run: (runId) => runIndex().get(safe(runId)) ?? readJson<RunRecord>(runFile(runId)),
    recordRun: (record) => {
      writeJson(runFile(record.runId), record)
      runIndex().set(record.runId, record)
    },
    removeRun: (runId) => {
      fs.rmSync(runFile(runId), { force: true })
      runIndex().delete(runId)
    },
    skills: () => names(skillsDir).flatMap((name) => readable(() => skill(name)) ?? []),
    skill,
    skillText: (name, revision) => {
      if (!Number.isSafeInteger(revision) || revision < 1) throw new UnsafeName("A revision is a positive whole number")
      const file = path.join(skillDir(name), `SKILL.r${revision}.md`)
      try {
        return fs.readFileSync(file, "utf8")
      } catch {
        return undefined
      }
    },
    saveSkill: (name, text, revision) => {
      const previous = skill(name)?.revisions ?? []
      const next: SkillRevision = {
        ...revision,
        revision: nextRevision(previous.at(-1)?.revision, skillDir(name), /^SKILL\.r(\d+)\.md$/),
        savedAt: new Date().toISOString()
      }
      writeAtomic(path.join(skillDir(name), `SKILL.r${next.revision}.md`), text)
      writeAtomic(path.join(skillDir(name), "SKILL.md"), text)
      writeJson(skillMeta(name), { name, revisions: [...previous, next] })
      return next
    },
    removeSkill: (name) => {
      if (!fs.existsSync(skillDir(name))) return false
      fs.rmSync(skillDir(name), { force: true, recursive: true })
      return true
    },
    config: () => readable(() => readJson<Config>(configFile)) ?? { ui: false },
    setConfig: (config) => writeJson(configFile, config),
    close: () => held?.close()
  }
}
