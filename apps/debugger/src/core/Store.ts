/**
 * The debugger's files: scripts with every saved revision, skills, the index
 * of runs started here, and the UI switch. One directory, plain files, so a
 * restart reads back exactly what was written.
 */
import { createHash, randomUUID } from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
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

const readJson = <A>(file: string): A | undefined => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as A
  } catch {
    return undefined
  }
}

/** Writes through a unique sibling temporary file, so concurrent writes and crashes never corrupt the target. */
const writeAtomic = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  fs.writeFileSync(temporary, text)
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

export interface Store {
  readonly root: string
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

export const open = (root: string): Store => {
  const scriptsDir = path.join(root, "scripts")
  const runsDir = path.join(root, "runs")
  const skillsDir = path.join(root, "skills")
  const workspace = path.join(root, "workspace")
  for (const directory of [scriptsDir, runsDir, skillsDir, workspace]) fs.mkdirSync(directory, { recursive: true })
  writeJson(path.join(root, "package.json"), { name: "smithers-debugger-data", private: true, type: "module" })
  writeJson(path.join(root, "tsconfig.base.json"), baseTsconfig)
  const installed = fileURLToPath(new URL("../../node_modules", import.meta.url))
  for (const name of linked) {
    const target = fs.realpathSync(path.join(installed, name))
    const link = path.join(root, "node_modules", name)
    fs.mkdirSync(path.dirname(link), { recursive: true })
    let current: string | undefined
    try {
      current = fs.readlinkSync(link)
    } catch {
      current = undefined
    }
    if (current !== target) {
      fs.rmSync(link, { force: true, recursive: true })
      fs.symlinkSync(target, link)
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
    fs.readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
  const skillDir = (name: string) => path.join(skillsDir, safe(name))
  const skillMeta = (name: string) => path.join(skillDir(name), "meta.json")
  const runFile = (runId: string) => path.join(runsDir, `${safe(runId)}.json`)
  const skill = (name: string) => readJson<SkillRecord>(skillMeta(name))

  return {
    root,
    engineFile: path.join(root, "engine.db"),
    workspace,
    scriptFile,
    scripts: () => names(scriptsDir).flatMap((id) => script(id) ?? []),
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
      const revision = (script(id)?.revisions.at(-1)?.revision ?? 0) + 1
      const directory = revisionDir(id, revision)
      fs.rmSync(directory, { force: true, recursive: true })
      fs.mkdirSync(directory, { recursive: true })
      fs.writeFileSync(path.join(directory, "flow.vibe"), text)
      writeJson(path.join(directory, "tsconfig.json"), { extends: "../../../tsconfig.base.json", include: ["flow.vibe"] })
      return revision
    },
    commitRevision: (id, record) => writeJson(metaFile(id), { id, revisions: [...(script(id)?.revisions ?? []), record] }),
    discardRevision: (id, revision) => fs.rmSync(revisionDir(id, revision), { force: true, recursive: true }),
    runs: () =>
      fs.readdirSync(runsDir).filter((name) => name.endsWith(".json")).flatMap((name) => readJson<RunRecord>(path.join(runsDir, name)) ?? [])
        .sort((left, right) => right.startedAt.localeCompare(left.startedAt)),
    run: (runId) => readJson<RunRecord>(runFile(runId)),
    recordRun: (record) => writeJson(runFile(record.runId), record),
    removeRun: (runId) => fs.rmSync(runFile(runId), { force: true }),
    skills: () => names(skillsDir).flatMap((name) => skill(name) ?? []),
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
      const next: SkillRevision = { ...revision, revision: (previous.at(-1)?.revision ?? 0) + 1, savedAt: new Date().toISOString() }
      writeAtomic(path.join(skillDir(name), `SKILL.r${next.revision}.md`), text)
      writeAtomic(path.join(skillDir(name), "SKILL.md"), text)
      writeJson(skillMeta(name), { name, revisions: [...previous, next] })
      return next
    },
    removeSkill: (name) => {
      if (skill(name) === undefined) return false
      fs.rmSync(skillDir(name), { force: true, recursive: true })
      return true
    },
    config: () => readJson<Config>(path.join(root, "config.json")) ?? { ui: false },
    setConfig: (config) => writeJson(path.join(root, "config.json"), config)
  }
}
