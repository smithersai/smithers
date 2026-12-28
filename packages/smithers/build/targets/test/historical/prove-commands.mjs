import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as Exec from "../../src/Exec.ts"
import { check } from "./check.mjs"
import { fixtures, lint, scriptPlan } from "./commands.mjs"

let text = readFileSync(new URL("./Commands.lean", import.meta.url), "utf8") + "\nopen Commands\n"
let count = 0
const json = JSON.stringify
const names = new Map([["/bin/sh", "sh"], ["/bin/bash", "bash"], [Exec.runtimeBinToken, "runtime"]])
for (const { dirs, source, config, file } of fixtures()) {
  const argv = lint(dirs.join("/") || ".", "//" + config.join("/"), "//" + source.join("/"))
  for (const [value, target] of [[argv[1], config], [argv[4], source], [argv[5], [...dirs, "local", "*.js"]]]) {
    const rest = value.split("/")
    let up = 0
    while (rest[0] === "..") {
      rest.shift()
      up++
    }
    assert.ok(rest.every((part) => part !== "" && part !== "." && part !== ".."))
    text += "example : resolve " + json(dirs) + " " + up + " " + json(rest) + " = some " + json(target) +
      " := by decide\n"
    count++
  }
  const name = names.get(scriptPlan(file)[0])
  assert.ok(name)
  text += "example : choose " + json(file) + " = ." + name + " := by decide\n"
  count++
}
check(text, count, 4)
