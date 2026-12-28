#!/usr/bin/env node
/** Allocate only incoming identities against main; published migration IDs never change. */
import { boundedSpawnSync as spawnSync } from "./process.mjs"
import { existsSync, readFileSync, readdirSync, renameSync } from "node:fs"
import { join, basename } from "node:path"
import { sourcePath, writeSource } from "./files.mjs"
import { pathToFileURL } from "node:url"
import { sameMigration } from "./conversion.mjs"

export const decisions = "apps/mvp/docs/decisions"
export const migrations = "apps/mvp/db/migrations"

export function jj(root, args) {
  const result = spawnSync("jj", ["--color=never", "--no-pager", "--config", "snapshot.auto-update-stale=false", ...args], { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 60000 })
  if (result.error || result.status !== 0) throw new Error(`jj ${args[0]}: ${result.error?.message ?? result.stderr}`)
  return result.stdout.trimEnd()
}
const lines = (text) => text ? text.split("\n") : []
const files = (root, rev, directory) => lines(jj(root, ["file", "list", "--ignore-working-copy", "-r", rev, directory]))
/** A migration's numeric identity, whichever source format holds it: `.ts`, or VibeLang's `.vibe`. */
export function migrationFile(name) {
  const match = name.match(/^(\d{4})_([a-zA-Z0-9_]+)\.(ts|vibe)$/)
  if (!match) return undefined
  return { name, id: Number(match[1]), digits: match[1], slug: match[2], stem: `${match[1]}_${match[2]}`, extension: `.${match[3]}` }
}
const identity = (path, directory) => {
  if (directory === migrations) {
    const entry = migrationFile(basename(path))
    return entry && { path, ...entry }
  }
  const match = basename(path).match(/^(\d{4,})-(.+)\.md$/)
  if (!match || match[2].endsWith(".test") || match[2].endsWith("-comparison")) return undefined
  return { path, id: Number(match[1]), digits: match[1], slug: match[2], stem: basename(path).replace(/\.md$/, "") }
}

/** Fail on duplicate numeric identities, including names differing only by slug. */
export function unique(paths, directory) {
  const seen = new Map()
  for (const path of paths) {
    const entry = identity(path, directory)
    if (!entry && directory === migrations && /^\d+_[^.]*\.(?:ts|vibe)$/.test(basename(path))) throw new Error(`Invalid migration name: ${path}`)
    if (!entry) continue
    if (seen.has(entry.id) && !(directory === decisions && entry.id === 38 &&
      new Set([seen.get(entry.id), path]).size === 2 &&
      [seen.get(entry.id), path].every((item) => ["apps/mvp/docs/decisions/0038-todo-retry.md", "apps/mvp/docs/decisions/0038-offline-branch-conversations.md"].includes(item)))) throw new Error(`Duplicate ${directory} number ${entry.digits}: ${seen.get(entry.id)}, ${path}`)
    seen.set(entry.id, path)
  }
}

/**
 * The `.vibe` file that replaces the published `.ts` migration at `path`, if the change is a source format conversion:
 * the `.ts` is gone, a `.vibe` of the same identity took its place, and {@link sameMigration} proves both run the same
 * statements. It keeps the published identity, so it allocates no number. Anything else is an edit, and refused.
 */
function conversionTarget(root, base, path, current) {
  const entry = identity(path, migrations)
  if (entry.extension !== ".ts" || existsSync(join(root, path))) return undefined
  const target = `${migrations}/${entry.stem}.vibe`
  if (!current.includes(target)) return undefined
  const published = jj(root, ["file", "show", "--ignore-working-copy", "-r", base, path])
  return sameMigration(published, readFileSync(join(root, target), "utf8")) ? target : undefined
}

/** Plan renames before rebasing, when each lane's additions are still unambiguous. */
export function planNumbers(root, target = "main@origin") {
  jj(root, ["status"])
  const base = jj(root, ["log", "--ignore-working-copy", "-r", `heads(::@ & ::${target})`, "--no-graph", "-T", 'commit_id ++ "\\n"'])
  if (!base || base.includes("\n")) throw new Error("Number allocation requires one common ancestor")
  const renames = []
  const conversions = new Set()
  for (const directory of [decisions, migrations]) {
    const prior = new Set(files(root, base, directory))
    const current = files(root, "@", directory)
    const published = files(root, target, directory)
    unique(published, directory)
    if (directory === migrations) {
      const changed = lines(jj(root, ["diff", "--from", base, "--to", "@", "--name-only", directory]))
      for (const path of changed) if (prior.has(path) && identity(path, directory)) {
        const converted = conversionTarget(root, base, path, current)
        if (converted === undefined) throw new Error(`Published migration is immutable: ${path}; add a new migration instead`)
        conversions.add(converted)
      }
    }
    unique(current, directory)
    const incoming = current.filter((path) => !prior.has(path) && !conversions.has(path)).map((path) => identity(path, directory)).filter(Boolean)
      .sort((a, b) => a.id - b.id || a.path.localeCompare(b.path))
    const used = new Set(published.map((path) => identity(path, directory)?.id).filter((id) => id !== undefined))
    let last = Math.max(0, ...used)
    for (const entry of incoming) {
      // Every incoming migration must follow every published one, even without a duplicate.
      const next = used.has(entry.id) || (directory === migrations && entry.id <= last) ? last + 1 : entry.id
      used.add(next)
      last = Math.max(last, next)
      if (next !== entry.id) {
        const digits = String(next).padStart(4, "0")
        const stem = `${digits}${directory === decisions ? "-" : "_"}${entry.slug}`
        renames.push({ ...entry, directory, next, to: join(directory, `${stem}${directory === decisions ? ".md" : entry.extension}`), newStem: stem })
      }
    }
  }
  return { base, target, renames }
}

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** Only rewrite lane-added lines; existing historical test boundaries stay byte-identical. */
export function applyNumbers(root, plan) {
  if (!plan.renames.length) return []
  const changed = lines(jj(root, ["diff", "--from", plan.base, "--to", "@", "--name-only"]))
  const writes = []
  for (const path of changed) {
    const absolute = sourcePath(root, path)
    if (!existsSync(absolute)) continue
    const original = readFileSync(absolute)
    if (original.includes(0)) continue
    const source = original.toString("utf8").split("\n")
    const added = new Set()
    const patch = jj(root, ["diff", "--from", plan.base, "--to", "@", "--git", "--context", "0", path])
    let line = 0
    for (const row of patch.split("\n")) {
      const hunk = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
      if (hunk) line = Number(hunk[1]) - 1
      else if (row.startsWith("+") && !row.startsWith("+++")) added.add(line++)
      else if (row.startsWith(" ")) line++
    }
    const migrationRenames = plan.renames.filter((entry) => entry.directory === migrations)
    const numberMap = new Map(migrationRenames.map((entry) => [entry.digits, String(entry.next).padStart(4, "0")]))
    if (migrationRenames.length) {
      const first = migrationRenames[0]
      numberMap.set(String(first.id - 1).padStart(4, "0"), String(first.next - 1).padStart(4, "0"))
    }
    for (const index of added) {
      let text = source[index]
      // One pass prevents cascading 0080 -> 0081 -> 0082 rewrites.
      const replacements = new Map()
      for (const entry of plan.renames) {
        replacements.set(entry.stem, entry.newStem)
        if (entry.directory === migrations) replacements.set(`${entry.id}_${entry.slug}`, `${entry.next}_${entry.slug}`)
      }
      // Whole names only: `0080_add_users_v2` and `10080_add_users` are other migrations.
      if (replacements.size) text = text.replace(new RegExp(`(?<!\\d)(?:${[...replacements.keys()].sort((a, b) => b.length - a.length).map(escape).join("|")})(?=$|[^a-zA-Z0-9_-])`, "g"), (value) => replacements.get(value))
      const decisionMap = new Map(plan.renames.filter((entry) => entry.directory === decisions).map((entry) => [entry.digits, String(entry.next).padStart(4, "0")]))
      text = text.replace(/(\b[Dd]ecision\s+`?|^#\s*|\[)(\d{4,})(?=$|[\s:\]`.,)])/g, (match, prefix, id) => decisionMap.has(id) ? `${prefix}${decisionMap.get(id)}` : match)
      // through("NNNN") and exact quoted boundaries occur only in added migration tests.
      if (path.startsWith("apps/mvp/db/") && /\.test\.(?:[cm]?ts|vibe)$/.test(path)) {
        text = text.replace(/(["'])(\d{4})\1/g, (match, quote, id) => numberMap.has(id) ? `${quote}${numberMap.get(id)}${quote}` : match)
      }
      source[index] = text
    }
    const next = source.join("\n")
    if (next !== original.toString("utf8")) writes.push([path, next])
  }
  // A lane's earlier commit holds only some of its files: rename those it holds.
  const held = plan.renames.filter((entry) => existsSync(join(root, entry.path)))
  // Validate all destinations before touching any files.
  for (const entry of held) if (existsSync(join(root, entry.to))) throw new Error(`Rename destination exists: ${entry.to}`)
  for (const [path, text] of writes) writeSource(root, path, text)
  for (const entry of held) renameSync(sourcePath(root, entry.path), sourcePath(root, entry.to))
  return plan.renames
}

/** The lane's commits from its common ancestor to `@`, oldest first, by change id; refuses a lane with a merge. */
export function laneCommits(root, base) {
  const rows = lines(jj(root, ["log", "--ignore-working-copy", "--reversed", "--no-graph", "-r", `${base}..@`,
    "-T", 'change_id ++ " " ++ parents.len() ++ "\\n"']))
  if (rows.some((row) => !row.endsWith(" 1"))) throw new Error("Number allocation needs a linear lane: one parent per commit")
  return rows.map((row) => row.split(" ")[0])
}

/**
 * Runs `edit` in a fresh child of each lane commit, oldest first, and makes what it leaves there that commit's
 * tree (only `paths` when given). `--restore-descendants` keeps every later commit's own tree, so no rewrite
 * conflicts with the commits above it. The working copy returns to the lane's head.
 */
export function eachLaneCommit(root, lane, edit, paths = () => []) {
  const [head, scratch] = jj(root, ["log", "--ignore-working-copy", "-r", "@", "--no-graph",
    "-T", 'change_id ++ " " ++ (empty && description == "")']).split(" ")
  // jj drops an empty, undescribed working copy once it moves away: that one is made again on the lane's top.
  const commits = scratch === "true" ? lane.filter((change) => change !== head) : lane
  if (!commits.length) return
  try {
    for (const change of commits) {
      jj(root, ["new", change])
      const only = edit(change)
      // An empty list: the edit changed nothing for this commit.
      if (only === undefined || only.length) {
        jj(root, ["restore", "--from", "@", "--into", change, "--restore-descendants", ...(only === undefined ? paths(change) : only)])
      }
      jj(root, ["abandon", "@"])
    }
  } finally {
    if (scratch === "true") jj(root, ["new", commits.at(-1)])
    else jj(root, ["edit", head])
  }
}

/**
 * `planNumbers` for the whole lane, then applied to every commit of it: each commit's tree gets the renames of the
 * files it holds and the references the lane had added by then, so every commit is valid on its own after the
 * rebase, not just the lane's head. A one-commit lane is edited in place, as before.
 */
export function prepareLane(root, target = "main@origin") {
  const plan = planNumbers(root, target)
  if (!plan.renames.length) return []
  const lane = laneCommits(root, plan.base)
  if (lane.length <= 1) return applyNumbers(root, plan)
  eachLaneCommit(root, lane, () => { applyNumbers(root, plan) })
  return plan.renames
}

/** Checks numeric uniqueness and exact registration without requiring an install. */
export function checkNumbers(root) {
  const treeFiles = (directory) => existsSync(join(root, directory)) ? readdirSync(join(root, directory)).map((name) => `${directory}/${name}`) : []
  for (const directory of [decisions, migrations]) unique(treeFiles(directory), directory)
  const manifest = join(root, "apps/mvp/db/MigrationManifest.ts")
  const database = existsSync(manifest) ? manifest : join(root, "apps/mvp/db/Database.ts")
  if (existsSync(database)) {
    const source = readFileSync(database, "utf8") + (existsSync(manifest) ? readFileSync(join(root, "apps/mvp/db/Database.ts"), "utf8") : "")
    for (const path of treeFiles(migrations)) {
      const entry = identity(path, migrations)
      if (!entry) continue
      if (!source.includes(`./migrations/${basename(path)}`) || !source.includes(`"${entry.stem}":`)) throw new Error(`Unregistered migration: ${path}`)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const root = jj(process.cwd(), ["workspace", "root"])
    const args = process.argv.slice(2)
    if (args[0] === "check") checkNumbers(root)
    else if (args[0] === "prepare" && args.length <= 2) {
      for (const entry of prepareLane(root, args[1] ?? "main@origin")) console.log(`RENUMBER ${entry.path} -> ${entry.to}`)
      checkNumbers(root)
    } else throw new Error("Usage: node .smithers/flows/land/numbering.mjs check|prepare [main@origin]\nprepare before rebase, under main-push.lock after fetch")
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
