// Count live versions, never allocated disk blocks. Each reference contributes
// to a full copy. Only the first reference to a version contributes to used.
export class Storage {
  #versions = new Map()
  #keys = new WeakMap()
  #full = 0
  #used = 0
  #shared = 0
  #unknown = 0
  #opaque = 0

  #key(file) {
    return file.sha || this.#keys.get(file) || file
  }

  #adjust(key, size, branch, delta) {
    if (!Number.isSafeInteger(size) || size < 0) {
      this.#unknown += delta
      return
    }
    const owners = this.#versions.get(key) ?? new Map()
    const before = owners.size
    const count = (owners.get(branch) || 0) + delta
    if (count) owners.set(branch, count)
    else owners.delete(branch)
    this.#full += delta * size
    if (before === 0 || owners.size === 0) {
      const sign = before === 0 ? 1 : -1
      this.#used += sign * size
      if (typeof key !== "string") this.#opaque += sign
    }
    // A second path on the same branch does not make a version cross-branch.
    if (before < 2 && owners.size >= 2) this.#shared += size
    if (before >= 2 && owners.size < 2) this.#shared -= size
    if (owners.size === 0) this.#versions.delete(key)
    else this.#versions.set(key, owners)
  }

  add(branch, files) {
    for (const file of files.values()) this.#adjust(this.#key(file), file.size, branch, 1)
  }

  replace(branch, old, next) {
    this.#adjust(this.#key(old), old.size, branch, -1)
    this.#adjust(this.#key(next), next.size, branch, 1)
  }

  // Only identify bytes the editor already has. Never crawl a directory or
  // fetch a GitHub blob for the meter. Git trees already provide blob IDs.
  async identify(file, bytes, git) {
    if (this.#key(file) !== file || !this.#versions.has(file)) return
    const data = git ? new Blob(["blob " + file.size + "\0", bytes]) : null
    const digest = await crypto.subtle.digest(git ? "SHA-1" : "SHA-256", data ? await data.arrayBuffer() : bytes)
    const key = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("")
    const current = this.#versions.get(file)
    if (!current) return // superseded edit, or another read already resolved it
    this.#keys.set(file, key)
    for (const [branch, count] of current) {
      this.#adjust(file, file.size, branch, -count)
      this.#adjust(key, file.size, branch, count)
    }
  }

  totals() {
    if (this.#unknown || !Number.isSafeInteger(this.#full)) return null
    return { full: this.#full, used: this.#used, saved: this.#full - this.#used,
      shared: this.#shared, private: this.#used - this.#shared, opaque: this.#opaque }
  }
}

export function size(bytes) {
  if (bytes < 1000) return bytes + " B"
  const unit = Math.min(5, Math.floor(Math.log10(bytes) / 3))
  return Number((bytes / 1000 ** unit).toPrecision(3)) + " " + ["B", "KB", "MB", "GB", "TB", "PB"][unit]
}
