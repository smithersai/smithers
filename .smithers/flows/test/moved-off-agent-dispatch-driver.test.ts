import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const driver = fileURLToPath(new URL("./moved-off-agent-dispatch-driver.mjs", import.meta.url))

// Supply only the arguments validated before each refusal. Never inherit a real
// guest session, broker address or person credential from the caller.
test("the dispatch driver validates every command before launching a guest", () => {
  const env: Record<string, string> = {}
  const refuse = (input: Record<string, string>, reason: string) => {
    const result = spawnSync(process.execPath, [driver], { encoding: "utf8", env: input, timeout: 5_000 })
    assert.equal(result.error, undefined)
    assert.equal(result.status, 1, result.stderr)
    assert.ok(result.stderr.includes(`AssertionError [ERR_ASSERTION]: ${reason}`), result.stderr)
    assert.equal(result.stdout, "")
  }
  for (const name of ["AGENT", "MOVE", "RETURN_BODY", "RETURN_RECEIPT"]) {
    const key = `SMITHERS_COL05_${name}_ARGV`
    for (const invalid of [undefined, "[]", "[42]"]) {
      refuse(invalid === undefined ? env : { ...env, [key]: invalid }, key)
    }
    env[key] = JSON.stringify(["missing-guest-command"])
  }
  refuse(env, "served Return URL and person credential required")
})
