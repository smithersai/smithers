import { readFileSync } from "node:fs"
import { check } from "./check.mjs"
import { listingTraces, precedence } from "./discovery.mjs"

let source = readFileSync(new URL("./Discovery.lean", import.meta.url), "utf8") + "\nopen Discovery\n"
let count = 0
for (const { closed, decisions, visible } of await precedence()) {
  const entries = decisions.map((n) => ["none", "some true", "some false"][n])
  source += "example : visible " + closed + " [" + entries.join(",") + "] = " + visible + " := by decide\n"
  count++
}
for (const { levels } of await listingTraces()) {
  for (let i = 0; i < levels.length; i += 32) {
    source += "example : bounded 32 [" + levels.slice(i, i + 32).join(",") + "] = true := by decide\n"
    count++
  }
}
check(source, count, 5)
