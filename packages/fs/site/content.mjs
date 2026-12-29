// The page's words and numbers. Every statement here has to be true of smithersai/sfs at `commit`.
import { readFileSync } from "node:fs"

export const read = file => readFileSync(new URL(file, import.meta.url), "utf8").trim()

// The revision documented in the manual quickstart. Change it only to one whose macOS workflow passed.
export const commit = "163ec0ac143a5d42fafadbe1744bb5b99c493934"
export const prompt = read("prompt.txt")

export const title = "Grove | A filesystem for every agent"
export const description = "Every branch is a folder on your machine, and files that branches share are stored once. Free and open source."
export const lead = "Give every agent a filesystem without copying the filesystem"
// From smithersai/sfs, bench/results.md. Disk is in megabytes of distinct blocks for all three agents.
export const proof = {
  title: "Disk used by three agents",
  rows: [
    { label: "Git worktrees", megabytes: 3413 },
    { label: "Grove (sfs)", megabytes: 1013 }
  ],
  note: "We ran npm install, built and tested three branches of Hono.",
  cost: "Installs took about twice as long with sfs.",
  source: ["How we measured", "https://github.com/smithersai/sfs/blob/main/bench/results.md"]
}
