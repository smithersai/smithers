import { readFileSync } from "node:fs"
import { check } from "./check.mjs"
import { listing, suite } from "./wide-inputs.mjs"
const goals = []
for (const [n, r, y] of await listing()) {
  goals.push("reads " + n + " = " + r + " ∧ yields " + n + " = " + y)
}
const { count, changes } = await suite()
for (const [id, observed] of changes) {
  goals.push("affected " + count + " " + id + " = " + JSON.stringify(observed))
}
const model = readFileSync(new URL("./Wide.lean", import.meta.url), "utf8")
check(model + "\nopen Wide\n" + goals.map((goal) => "example : " + goal + " := by decide\n").join(""), goals.length, 3)
