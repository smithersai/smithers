import assert from "node:assert/strict"
import { test } from "node:test"
import * as Shell from "../../src/Shell.ts"
import * as Target from "../../src/Target.ts"
// 010fdd2107198233c6431f4a04a0594560bfce61, declaration half only.
test("Shell.Build retains exclusive tier across output and cache combinations", () => {
  for (const exclusive of [true, false, undefined, "execution"]) {
    for (const output of [{ outFiles: ["result"] }, { outDirs: ["out"] }, { cache: false }]) {
      const options = { shell: "printf ok", ...output, ...(exclusive === undefined ? {} : { exclusive }) }
      const target = Shell.Build(options), { attrs } = Target.metadata(target)
      assert.equal(Target.isExclusive(attrs), exclusive === true)
      assert.equal(Target.requiresExclusiveExecution(attrs), exclusive === true || exclusive === "execution")
    }
  }
})
test("invalid exclusive declarations fail rather than silently entering ordinary execution", () => {
  for (const exclusive of ["true", "false", "all", 1, null, {}, []]) {
    assert.throws(() => Shell.Build({ shell: "printf ok", outFiles: ["result"], exclusive }))
  }
  assert.throws(() => Shell.Build({ shell: "printf ok", exclusive: true }))
})
