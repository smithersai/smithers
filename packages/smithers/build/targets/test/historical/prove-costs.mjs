import { readFileSync } from "node:fs"
import { check } from "./check.mjs"
import { buffers, hotIndex } from "./costs.mjs"
const { sizes, observed, traces } = await buffers()
const text = readFileSync(new URL("./Costs.lean", import.meta.url), "utf8")
const json = JSON.stringify
const cases = observed.map((cap, i) => "buffer 262144 " + sizes[i] + " = " + cap)
cases.push("budget 262144 " + json(sizes) + " = " + observed.reduce((a, b) => a + b, 0))
// Compare per-batch opens and settled file/directory checks with the same law.
for (const [known, picks, total] of [...traces, ...await hotIndex()]) {
  cases.push("(newKeys " + json(known) + " " + json(picks) + ").length = " + total)
}
check(text + "\nopen Costs\n" + cases.map((goal) => "example : " + goal + " := by decide\n").join(""), cases.length, 4)
