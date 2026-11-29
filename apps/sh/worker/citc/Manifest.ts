/**
 * Compact binary SFS1 Tree Manifest codec shared byte-for-byte with Zig `sfsd`.
 *
 * Binary format (little-endian):
 *   Header (16 bytes):
 *     [0..4]   magic   = "SFS1"
 *     [4..8]   version = 1 (u32)
 *     [8..12]  count   = entry count (u32)
 *     [12..16] flags   = 0 (u32)
 *   Repeated `count` entries (sorted lexicographically by `path`):
 *     kind:        u8       (1 = file, 2 = dir, 3 = symlink)
 *     mode:        u32 LE   (POSIX mode bits, e.g. 0o100644)
 *     size:        u64 LE   (byte size for file, target length for symlink, 0 for dir)
 *     sha256:      [32]u8   (raw 32-byte digest for file, 32 zero bytes otherwise)
 *     path_len:    u16 LE
 *     path_bytes:  [path_len]u8   (normalized relative POSIX path, no leading/trailing slash)
 *     target_len:  u16 LE
 *     target_bytes:[target_len]u8 (symlink target when kind == 3)
 */

export type EntryKind = "file" | "dir" | "symlink"

export interface TreeEntry {
  readonly path: string
  readonly kind: EntryKind
  readonly mode: number
  readonly size: number
  readonly sha256: string
  readonly target?: string | undefined
}

const MAGIC = new Uint8Array([0x53, 0x46, 0x53, 0x31]) // "SFS1"
const VERSION = 1
const ZERO_SHA256 = "0".repeat(64)
const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const MAX_SFS1_ENTRIES = 1_000_000

function hasUnpairedSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= str.length) return true
      const next = str.charCodeAt(i + 1)
      if (next < 0xdc00 || next > 0xdfff) return true
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

export function normalizeManifestPath(raw: string): string {
  if (raw.includes("\0")) {
    throw new Error(`manifest path contains NUL byte`)
  }
  if (hasUnpairedSurrogate(raw)) {
    throw new Error(`manifest path contains unpaired UTF-16 surrogate`)
  }
  const trimmed = raw.replace(/^\/+/, "").replace(/\/+$/, "")
  if (trimmed.length === 0) {
    throw new Error("manifest path cannot be empty")
  }
  const parts = trimmed.split("/")
  for (const part of parts) {
    if (part.length === 0 || part === "." || part === "..") {
      throw new Error(`invalid manifest path segment in "${raw}"`)
    }
  }
  return parts.join("/")
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length !== 64) {
    throw new Error(`expected 64-char sha256 hex, got length ${hex.length}`)
  }
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    if (Number.isNaN(byte)) {
      throw new Error(`invalid hex byte at offset ${i * 2}`)
    }
    out[i] = byte
  }
  return out
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = ""
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0")
  }
  return out
}

function kindToByte(kind: EntryKind): number {
  switch (kind) {
    case "file":
      return 1
    case "dir":
      return 2
    case "symlink":
      return 3
  }
}

function byteToKind(byte: number): EntryKind {
  switch (byte) {
    case 1:
      return "file"
    case 2:
      return "dir"
    case 3:
      return "symlink"
    default:
      throw new Error(`invalid SFS1 entry kind byte: ${byte}`)
  }
}

/**
 * Normalize, deduplicate, ensure parent directories exist, and sort lexicographically.
 */
export function canonicalizeTreeEntries(entries: ReadonlyArray<TreeEntry>): ReadonlyArray<TreeEntry> {
  const byPath = new Map<string, TreeEntry>()
  for (const entry of entries) {
    const path = normalizeManifestPath(entry.path)
    const sha256 = entry.kind === "file" ? entry.sha256.toLowerCase() : ZERO_SHA256
    if (entry.kind === "file" && !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error(`file entry "${path}" has invalid sha256`)
    }
    const perm = (entry.mode || (entry.kind === "dir" ? 0o755 : entry.kind === "symlink" ? 0o777 : 0o644)) & 0o7777
    const mode =
      entry.kind === "dir"
        ? 0o040000 | perm
        : entry.kind === "symlink"
          ? 0o120000 | (perm || 0o777)
          : 0o100000 | perm
    const target = entry.kind === "symlink" ? (entry.target ?? "") : undefined
    if (entry.kind === "file" && (!Number.isSafeInteger(entry.size) || entry.size < 0)) {
      throw new Error(`file entry "${path}" has invalid size: ${entry.size}`)
    }
    const size = entry.kind === "dir" ? 0 : entry.kind === "symlink" ? encoder.encode(target ?? "").byteLength : entry.size
    byPath.set(path, { path, kind: entry.kind, mode, size, sha256, ...(target !== undefined ? { target } : {}) })
  }

  // Ensure every ancestor directory exists and NEVER collides with a file/symlink!
  for (const path of Array.from(byPath.keys())) {
    let slash = path.indexOf("/")
    while (slash !== -1) {
      const parent = path.slice(0, slash)
      const existing = byPath.get(parent)
      if (existing === undefined) {
        byPath.set(parent, {
          path: parent,
          kind: "dir",
          mode: 0o040755,
          size: 0,
          sha256: ZERO_SHA256
        })
      } else if (existing.kind !== "dir") {
        throw new Error(`invalid tree: non-directory "${parent}" has descendant "${path}"`)
      }
      slash = path.indexOf("/", slash + 1)
    }
  }
  return Array.from(byPath.values()).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

export function encodeSfs1Manifest(entries: ReadonlyArray<TreeEntry>): Uint8Array {
  const sorted = canonicalizeTreeEntries(entries)
  if (sorted.length > MAX_SFS1_ENTRIES) {
    throw new Error(`SFS1 manifest entry count ${sorted.length} exceeds limit ${MAX_SFS1_ENTRIES}`)
  }
  const encodedPaths: Uint8Array[] = []
  const encodedTargets: Uint8Array[] = []
  let totalBytes = 16

  for (const entry of sorted) {
    const pathBytes = encoder.encode(entry.path)
    const targetBytes = entry.kind === "symlink" ? encoder.encode(entry.target ?? "") : new Uint8Array(0)
    if (pathBytes.byteLength > 0xffff) {
      throw new Error(`path exceeds u16 length: ${entry.path}`)
    }
    if (targetBytes.byteLength > 0xffff) {
      throw new Error(`symlink target exceeds u16 length: ${entry.path}`)
    }
    encodedPaths.push(pathBytes)
    encodedTargets.push(targetBytes)
    totalBytes += 1 + 4 + 8 + 32 + 2 + pathBytes.byteLength + 2 + targetBytes.byteLength
  }

  const buf = new Uint8Array(totalBytes)
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  buf.set(MAGIC, 0)
  view.setUint32(4, VERSION, true)
  view.setUint32(8, sorted.length, true)
  view.setUint32(12, 0, true)

  let offset = 16
  for (let i = 0; i < sorted.length; i++) {
    const entry = sorted[i]!
    const pathBytes = encodedPaths[i]!
    const targetBytes = encodedTargets[i]!
    buf[offset] = kindToByte(entry.kind)
    offset += 1
    view.setUint32(offset, entry.mode >>> 0, true)
    offset += 4
    view.setBigUint64(offset, BigInt(entry.size), true)
    offset += 8
    buf.set(hexToBytes(entry.sha256), offset)
    offset += 32
    view.setUint16(offset, pathBytes.byteLength, true)
    offset += 2
    buf.set(pathBytes, offset)
    offset += pathBytes.byteLength
    view.setUint16(offset, targetBytes.byteLength, true)
    offset += 2
    buf.set(targetBytes, offset)
    offset += targetBytes.byteLength
  }

  return buf
}

export interface ManifestDeltaEntry {
  readonly path: string
  readonly op: "put" | "mkdir" | "symlink" | "tombstone"
  readonly mode?: number | undefined
  readonly size?: number | undefined
  readonly sha256?: string | undefined
  readonly target?: string | undefined
}

function removeDescendants(byPath: Map<string, TreeEntry>, dirPath: string): void {
  const prefix = `${dirPath}/`
  for (const existing of Array.from(byPath.keys())) {
    if (existing.startsWith(prefix)) {
      byPath.delete(existing)
    }
  }
}

export function applyManifestDelta(
  baseEntries: ReadonlyArray<TreeEntry>,
  delta: ReadonlyArray<ManifestDeltaEntry>
): ReadonlyArray<TreeEntry> {
  const byPath = new Map<string, TreeEntry>()
  for (const entry of baseEntries) {
    byPath.set(entry.path, entry)
  }

  for (const change of delta) {
    const clean = normalizeManifestPath(change.path)
    if (change.op === "tombstone") {
      byPath.delete(clean)
      removeDescendants(byPath, clean)
      continue
    }
    if (change.op === "mkdir") {
      byPath.set(clean, {
        path: clean,
        kind: "dir",
        mode: change.mode ?? 0o040755,
        size: 0,
        sha256: ZERO_SHA256
      })
      continue
    }
    if (change.op === "symlink") {
      // Replacing a directory with a symlink removes any previous descendants under that path
      if (byPath.get(clean)?.kind === "dir") removeDescendants(byPath, clean)
      const target = change.target ?? ""
      byPath.set(clean, {
        path: clean,
        kind: "symlink",
        mode: change.mode ?? 0o120777,
        size: encoder.encode(target).byteLength,
        sha256: ZERO_SHA256,
        target
      })
      continue
    }
    if (change.sha256 === undefined || !/^[0-9a-fA-F]{64}$/.test(change.sha256)) {
      throw new Error(`delta put for "${clean}" requires 64-char hex sha256`)
    }
    if (byPath.get(clean)?.kind === "dir") removeDescendants(byPath, clean)
    byPath.set(clean, {
      path: clean,
      kind: "file",
      mode: change.mode ?? 0o100644,
      size: change.size ?? 0,
      sha256: change.sha256.toLowerCase()
    })
  }

  return canonicalizeTreeEntries(Array.from(byPath.values()))
}

export function decodeSfs1Manifest(buf: Uint8Array): ReadonlyArray<TreeEntry> {
  if (buf.byteLength < 16) {
    throw new Error(`SFS1 manifest too short (${buf.byteLength} bytes)`)
  }
  for (let i = 0; i < 4; i++) {
    if (buf[i] !== MAGIC[i]) {
      throw new Error("invalid SFS1 magic")
    }
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const version = view.getUint32(4, true)
  if (version !== VERSION) {
    throw new Error(`unsupported SFS1 version: ${version}`)
  }
  const count = view.getUint32(8, true)
  if (count > MAX_SFS1_ENTRIES) {
    throw new Error(`SFS1 entry count ${count} exceeds limit ${MAX_SFS1_ENTRIES}`)
  }
  const flags = view.getUint32(12, true)
  if (flags !== 0) {
    throw new Error(`unsupported SFS1 flags: ${flags}`)
  }
  let offset = 16
  const entries: TreeEntry[] = []
  const seen = new Map<string, EntryKind>()

  for (let i = 0; i < count; i++) {
    if (offset + 49 > buf.byteLength) {
      throw new Error(`truncated SFS1 entry ${i}`)
    }
    const kind = byteToKind(buf[offset]!)
    offset += 1
    const mode = view.getUint32(offset, true)
    offset += 4
    const sizeBig = view.getBigUint64(offset, true)
    if (sizeBig > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error(`SFS1 entry ${i} size exceeds MAX_SAFE_INTEGER`)
    }
    const size = Number(sizeBig)
    offset += 8
    const sha256 = bytesToHex(buf.subarray(offset, offset + 32))
    offset += 32
    const pathLen = view.getUint16(offset, true)
    offset += 2
    if (offset + pathLen + 2 > buf.byteLength) {
      throw new Error(`truncated SFS1 path in entry ${i}`)
    }
    const rawPath = decoder.decode(buf.subarray(offset, offset + pathLen))
    const path = normalizeManifestPath(rawPath)
    if (path !== rawPath) {
      throw new Error(`non-canonical SFS1 path: "${rawPath}"`)
    }
    if (seen.has(path)) {
      throw new Error(`duplicate SFS1 path: "${path}"`)
    }
    seen.set(path, kind)
    offset += pathLen
    const targetLen = view.getUint16(offset, true)
    offset += 2
    if (offset + targetLen > buf.byteLength) {
      throw new Error(`truncated SFS1 target in entry ${i}`)
    }
    const target = targetLen > 0 ? decoder.decode(buf.subarray(offset, offset + targetLen)) : undefined
    if (kind !== "symlink" && targetLen > 0) {
      throw new Error(`non-symlink SFS1 entry "${path}" has non-empty target`)
    }
    offset += targetLen
    entries.push({ path, kind, mode, size, sha256, ...(target !== undefined ? { target } : {}) })
  }

  if (offset !== buf.byteLength) {
    throw new Error(`trailing bytes in SFS1 manifest (${buf.byteLength - offset} bytes)`)
  }

  for (const path of seen.keys()) {
    let slash = path.indexOf("/")
    while (slash !== -1) {
      const parent = path.slice(0, slash)
      const pk = seen.get(parent)
      if (pk !== undefined && pk !== "dir") {
        throw new Error(`invalid SFS1 tree: non-dir "${parent}" has descendant "${path}"`)
      }
      slash = path.indexOf("/", slash + 1)
    }
  }

  return entries
}
