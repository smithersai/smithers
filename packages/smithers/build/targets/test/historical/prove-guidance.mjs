import { readFileSync } from "node:fs"
import { check } from "./check.mjs"
import { observe } from "./guidance.mjs"
const model = readFileSync(new URL("./Guidance.lean", import.meta.url), "utf8")
const goals = observe().map(({ eligible, chosen }) => {
  const list = eligible.map(([i, d]) => "(" + i + "," + d + ")").join(",")
  return "example : selected [" + list + "] = " + (chosen < 0 ? "none" : "some " + chosen) + " := by decide\n"
})
check(model + "\nopen Guidance\n" + goals.join(""), goals.length, 2)
