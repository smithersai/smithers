/** The record: content-addressed snapshots plus one append-only, hash-chained ledger of observations. */
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import { sha256 } from "./text.mjs"

export const seal = (record, prev) => {
  const body = { ...record, prev }
  return { ...body, id: sha256(JSON.stringify(body)) }
}

/** Reads ledger text and checks every link. A torn last line, left by a crash mid-append, is reported and not used. */
export const readLedger = (text) => {
  const lines = text.split("\n")
  const torn = lines.pop() !== ""
  const records = []
  let prev = null
  for (const [index, line] of lines.entries()) {
    let record
    try {
      record = JSON.parse(line)
    } catch {
      throw new Error(`ledger line ${index + 1} is not JSON`)
    }
    const { id, ...body } = record
    if (body.prev !== prev || sha256(JSON.stringify(body)) !== id) throw new Error(`ledger line ${index + 1} was altered`)
    records.push(record)
    prev = id
  }
  return { records, torn }
}

const atomic = (path, bytes) => {
  const temp = `${path}.${process.pid}.tmp`
  const fd = openSync(temp, "w")
  try {
    writeFileSync(fd, bytes)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(temp, path)
}

export const openStore = (dir) => {
  const ledger = join(dir, "ledger.jsonl")
  const object = (hash) => {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("bad snapshot name")
    return join(dir, "snapshots", hash.slice(0, 2), `${hash}.gz`)
  }
  const load = () => existsSync(ledger) ? readLedger(readFileSync(ledger, "utf8")).records : []
  return {
    dir,
    records: load,
    snapshot: (hash) => {
      const body = gunzipSync(readFileSync(object(hash)))
      if (sha256(body) !== hash) throw new Error(`snapshot ${hash.slice(0, 12)} was altered`)
      return body.toString("utf8")
    },
    keep: (body) => {
      const hash = sha256(body)
      const path = object(hash)
      if (!existsSync(path)) {
        mkdirSync(join(path, ".."), { recursive: true })
        atomic(path, gzipSync(body, { level: 9 }))
      }
      return hash
    },
    append: (records) => {
      mkdirSync(dir, { recursive: true })
      const text = existsSync(ledger) ? readFileSync(ledger, "utf8") : ""
      const { records: old, torn } = readLedger(text)
      // Only a writer, which holds the lock, may cut a torn line. A reader could be looking at an append in progress.
      if (torn) atomic(ledger, text.slice(0, text.lastIndexOf("\n") + 1))
      let prev = old.at(-1)?.id ?? null
      const sealed = records.map((record) => {
        const next = seal(record, prev)
        prev = next.id
        return next
      })
      appendFileSync(ledger, sealed.map((record) => JSON.stringify(record) + "\n").join(""))
      return sealed
    },
    /** One writer at a time. A lock is taken over when its process is gone, or after an hour, as numbers are reused. */
    lock: () => {
      mkdirSync(dir, { recursive: true })
      const path = join(dir, "lock")
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          writeFileSync(path, String(process.pid), { flag: "wx" })
          return () => rmSync(path, { force: true })
        } catch (error) {
          if (error.code !== "EEXIST") throw error
          const pid = Number(readFileSync(path, "utf8"))
          let alive = pid > 0
          try {
            process.kill(pid, 0)
          } catch (failure) {
            alive = failure.code === "EPERM"
          }
          if (alive && Date.now() - statSync(path).mtimeMs < 3_600_000) throw new Error(`another signal run (process ${pid}) is writing ${dir}`)
          rmSync(path, { force: true })
        }
      }
      throw new Error(`could not lock ${dir}`)
    }
  }
}
export { atomic }
