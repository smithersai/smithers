/**
 * Pure 3-way tree merge for Layer 1 (`@smithers/hub`) stack rebasing.
 *
 * Preserves ALL entry kinds (explicit directories, files, symlinks) and detects
 * both content conflicts and structural ancestor/descendant (file-vs-directory) conflicts.
 */
import { canonicalizeTreeEntries, type TreeEntry } from "./Manifest.ts"

export interface MergeConflict {
  readonly path: string
  readonly reason: "modify-modify" | "modify-delete" | "add-add" | "type-conflict" | "file-dir-conflict"
  readonly ours?: TreeEntry | undefined
  readonly theirs?: TreeEntry | undefined
}

export interface ThreeWayMergeResult {
  readonly ok: boolean
  readonly merged: ReadonlyArray<TreeEntry>
  readonly conflicts: ReadonlyArray<MergeConflict>
}

function entriesEqual(a: TreeEntry | undefined, b: TreeEntry | undefined): boolean {
  if (a === undefined && b === undefined) return true
  if (a === undefined || b === undefined) return false
  return (
    a.kind === b.kind &&
    a.mode === b.mode &&
    a.size === b.size &&
    a.sha256 === b.sha256 &&
    (a.target ?? "") === (b.target ?? "")
  )
}

function toMap(entries: ReadonlyArray<TreeEntry>): Map<string, TreeEntry> {
  const m = new Map<string, TreeEntry>()
  for (const e of entries) {
    m.set(e.path, e)
  }
  return m
}

/**
 * Pure 3-way merge of `(base, ours=main, theirs=stack)` preserving explicit directories
 * and detecting file/directory ancestor-descendant structural conflicts.
 */
export function threeWayMergeTrees(
  base: ReadonlyArray<TreeEntry>,
  ours: ReadonlyArray<TreeEntry>,
  theirs: ReadonlyArray<TreeEntry>,
): ThreeWayMergeResult {
  const baseMap = toMap(base)
  const oursMap = toMap(ours)
  const theirsMap = toMap(theirs)

  const allPaths = new Set<string>()
  for (const p of baseMap.keys()) allPaths.add(p)
  for (const p of oursMap.keys()) allPaths.add(p)
  for (const p of theirsMap.keys()) allPaths.add(p)

  const sortedPaths = Array.from(allPaths).sort()
  const mergedMap = new Map<string, TreeEntry>()
  const conflicts: Array<MergeConflict> = []

  for (const path of sortedPaths) {
    const b = baseMap.get(path)
    const o = oursMap.get(path)
    const t = theirsMap.get(path)

    if (entriesEqual(o, t)) {
      if (o !== undefined) mergedMap.set(path, o)
      continue
    }
    if (entriesEqual(b, o)) {
      if (t !== undefined) mergedMap.set(path, t)
      continue
    }
    if (entriesEqual(b, t)) {
      if (o !== undefined) mergedMap.set(path, o)
      continue
    }

    if (b === undefined) {
      conflicts.push({ path, reason: "add-add", ours: o, theirs: t })
    } else if (o === undefined || t === undefined) {
      conflicts.push({ path, reason: "modify-delete", ours: o, theirs: t })
    } else if (o.kind !== t.kind) {
      conflicts.push({ path, reason: "type-conflict", ours: o, theirs: t })
    } else {
      conflicts.push({ path, reason: "modify-modify", ours: o, theirs: t })
    }
  }

  for (const [path, entry] of mergedMap) {
    let slash = path.indexOf("/")
    while (slash !== -1) {
      const ancestor = path.slice(0, slash)
      const ancEntry = mergedMap.get(ancestor)
      if (ancEntry !== undefined && ancEntry.kind !== "dir") {
        conflicts.push({
          path: ancestor,
          reason: "file-dir-conflict",
          ours: oursMap.get(ancestor) ?? ancEntry,
          theirs: theirsMap.get(path) ?? entry,
        })
      }
      slash = path.indexOf("/", slash + 1)
    }
  }

  if (conflicts.length > 0) {
    return { ok: false, merged: [], conflicts }
  }
  return { ok: true, merged: canonicalizeTreeEntries(Array.from(mergedMap.values())), conflicts: [] }
}
