// The page's words and numbers. Every statement here has to be true of smithersai/sfs at `commit`.
import { pairGrove } from "./pair-client.mjs"
import { readFileSync } from "node:fs"

export const read = file => readFileSync(new URL(file, import.meta.url), "utf8").trim()

// The revision documented in the manual quickstart. Change it only to one whose macOS workflow passed.
export const commit = "163ec0ac143a5d42fafadbe1744bb5b99c493934"
export const prompt = read("prompt.txt").replace("PAIR_FUNCTION", pairGrove.toString())

export const title = "Grove | A filesystem for every agent"
export const description = "Give each agent its own file system locally, in the cloud or in the browser. Unchanged files share storage. Free and open source."
export const lead = "Give every agent a filesystem without copying the filesystem"
// From smithersai/sfs, bench/results.md. Disk is in megabytes of distinct blocks for all three agents.
export const proof = {
  rows: [
    { label: "Git worktrees", megabytes: 3413 },
    { label: "Grove (sfs)", megabytes: 1013 }
  ],
  note: "Three Hono branches, installed, built and tested.",
  cost: "Installs took about twice as long with sfs.",
  source: ["How we measured", "https://github.com/smithersai/sfs/blob/main/bench/results.md"]
}
