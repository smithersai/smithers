import { readFileSync } from "node:fs"
import * as S from "../../src/Scheduler.ts"
import { check } from "./check.mjs"

const natList = (xs) => "[" + xs.join(",") + "]"
const edgeList = (xs) => "[" + xs.map(([a, b]) => `(${a},${b})`).join(",") + "]"
let state = 87131, checks = 0
const random = (n) => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return state % n
}
let source = readFileSync(new URL("./Invariants.lean", import.meta.url), "utf8") + "\nopen HistoricalTargets\n"
for (let trial = 0; trial < 64; trial++) {
  const n = 3 + random(15), bins = 1 + random(5)
  const targets = Array.from(
    { length: n },
    (_, i) => ({ label: String(i), dependencies: Array.from({ length: random(4) }, () => String(random(n))) })
  )
  const edges = targets.flatMap((t) => t.dependencies.map((d) => [Number(t.label), Number(d)]))
  const times = new Map(targets.filter(() => random(2)).map((t) => [t.label, random(60)]))
  const p = S.partition(targets, bins, trial % 3 === 0 ? undefined : times)
  const owned = []
  for (let i = 0; i < bins; i++) {
    const selection = p.select(i), roots = selection.owned.map(Number), closure = [...selection.closure].map(Number)
    owned.push(...roots)
    source += `example : closed ${edgeList(edges)} ${natList(closure)} = true := by decide\n`
    source += `example : includes ${natList(roots)} ${natList(closure)} = true := by decide\n`
    checks += 2
  }
  // Count each observed owner directly: mergeSort is opaque to kernel decide.
  for (let label = 0; label < n; label++) {
    source += `example : (${natList(owned)} : List Nat).count ${label} = 1 := by decide\n`
    checks++
  }
  source += `example : (${natList(owned)} : List Nat).length = ${n} := by decide\n`
  checks++
}
// A negative control verifies the checker itself rejects an omitted prerequisite.
source += "example : closed [(0,1)] [0] = false := by decide\n"
checks++
check(source, checks, 6)
