/**
 * Pure Git object-format hashing helpers (blob, tree, commit) and SHA-256.
 *
 * Uses raw UTF-8 byte comparison with Git's directory trailing-slash sorting rule
 * so tree OIDs match canonical Git across all Unicode codepoints.
 */
import * as nodeCrypto from "node:crypto"
import type { TreeEntry } from "./Manifest.ts"

const encoder = new TextEncoder()

export function sha256Hex(bytes: Uint8Array): string {
  return nodeCrypto.createHash("sha256").update(bytes).digest("hex")
}

export function sha1Hex(bytes: Uint8Array): string {
  return nodeCrypto.createHash("sha1").update(bytes).digest("hex")
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.toLowerCase()
  if (clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) {
    throw new Error(`Invalid hex string: ${hex}`)
  }
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function gitObjectHash(type: "blob" | "tree" | "commit", payload: Uint8Array): string {
  const header = encoder.encode(`${type} ${payload.byteLength}\0`)
  const h = nodeCrypto.createHash("sha1")
  h.update(header)
  h.update(payload)
  return h.digest("hex")
}

export function hashGitBlob(bytes: Uint8Array): string {
  return gitObjectHash("blob", bytes)
}

interface DirNode {
  readonly dirs: Map<string, DirNode>
  readonly leaves: Map<string, { readonly gitMode: string; readonly oidHex: string }>
}

function makeDirNode(): DirNode {
  return { dirs: new Map(), leaves: new Map() }
}

function gitModeForEntry(entry: TreeEntry): string {
  if (entry.kind === "symlink") return "120000"
  if ((entry.mode & 0o111) !== 0) return "100755"
  return "100644"
}

function compareGitTreeKeys(aName: Uint8Array, aIsDir: boolean, bName: Uint8Array, bIsDir: boolean): number {
  const minLen = Math.min(aName.byteLength, bName.byteLength)
  for (let i = 0; i < minLen; i++) {
    const diff = aName[i]! - bName[i]!
    if (diff !== 0) return diff
  }
  if (aName.byteLength === bName.byteLength) {
    return (aIsDir ? 1 : 0) - (bIsDir ? 1 : 0)
  }
  if (aName.byteLength < bName.byteLength) {
    // Git sorts directories as if followed by '/' (0x2f)
    const aNext = aIsDir ? 0x2f : -1
    return aNext - bName[minLen]!
  }
  const bNext = bIsDir ? 0x2f : -1
  return aName[minLen]! - bNext
}

function hashDirNode(node: DirNode): string {
  const items: Array<{ readonly nameBytes: Uint8Array; readonly isDir: boolean; readonly mode: string; readonly oidHex: string }> = []
  for (const [name, child] of node.dirs) {
    const childOid = hashDirNode(child)
    items.push({ nameBytes: encoder.encode(name), isDir: true, mode: "40000", oidHex: childOid })
  }
  for (const [name, leaf] of node.leaves) {
    items.push({ nameBytes: encoder.encode(name), isDir: false, mode: leaf.gitMode, oidHex: leaf.oidHex })
  }

  items.sort((a, b) => compareGitTreeKeys(a.nameBytes, a.isDir, b.nameBytes, b.isDir))

  const chunks: Uint8Array[] = []
  let total = 0
  for (const item of items) {
    const modePrefix = encoder.encode(`${item.mode} `)
    const nul = new Uint8Array([0])
    const oidBytes = hexToBytes(item.oidHex)
    chunks.push(modePrefix, item.nameBytes, nul, oidBytes)
    total += modePrefix.byteLength + item.nameBytes.byteLength + 1 + oidBytes.byteLength
  }

  const payload = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    payload.set(c, offset)
    offset += c.byteLength
  }
  return gitObjectHash("tree", payload)
}

/**
 * Compute the canonical Git tree OID for a sorted list of TreeEntry items.
 */
export function computeGitTreeOid(entries: ReadonlyArray<TreeEntry>, blobOidsByPath: ReadonlyMap<string, string>): string {
  const root = makeDirNode()
  for (const entry of entries) {
    if (entry.kind === "dir") continue
    const parts = entry.path.split("/")
    let cur = root
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!
      let next = cur.dirs.get(seg)
      if (!next) {
        next = makeDirNode()
        cur.dirs.set(seg, next)
      }
      cur = next
    }
    const leafName = parts[parts.length - 1]!
    const oidHex =
      entry.kind === "symlink"
        ? hashGitBlob(encoder.encode(entry.target ?? ""))
        : blobOidsByPath.get(entry.path) ?? hashGitBlob(new Uint8Array(0))
    cur.leaves.set(leafName, { gitMode: gitModeForEntry(entry), oidHex })
  }
  return hashDirNode(root)
}

export function computeGitCommitOid(input: {
  readonly treeOid: string
  readonly parentOids: ReadonlyArray<string>
  readonly author: string
  readonly email: string
  readonly timestampSec: number
  readonly message: string
}): string {
  const lines: string[] = [`tree ${input.treeOid}`]
  for (const p of input.parentOids) {
    lines.push(`parent ${p}`)
  }
  lines.push(`author ${input.author} <${input.email}> ${input.timestampSec} +0000`)
  lines.push(`committer ${input.author} <${input.email}> ${input.timestampSec} +0000`)
  lines.push("")
  lines.push(input.message.endsWith("\n") ? input.message : `${input.message}\n`)
  return gitObjectHash("commit", encoder.encode(lines.join("\n")))
}
