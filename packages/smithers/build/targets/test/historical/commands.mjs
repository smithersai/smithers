import assert from "node:assert/strict"
import * as EsLint from "../../src/EsLint.ts"
import * as Input from "../../src/Input.ts"
import * as Shell from "../../src/Shell.ts"
import * as Target from "../../src/Target.ts"
import { packageManager } from "../toolchain.ts"

function plan(target) {
  const { ast } = Target.plan(target)
  assert.equal(ast._tag, "ActionCall")
  assert.equal(ast.action, "smithers-build/exec")
  return structuredClone(ast.payload)
}

export function lint(cwd, config, source, tool = EsLint) {
  const sources = [Input.glob(source), Input.glob("local/*.js")]
  const configs = [Input.file(config)]
  const target = tool.EsLint({ cwd, sources, configs, deps: [], maxWarnings: 0, fix: false, packageManager })
  const { argv, cwd: directory } = plan(target)
  assert.equal(directory, cwd)
  assert.deepEqual(Target.metadata(target).inputs, [...sources, ...configs])
  assert.deepEqual(argv.slice(0, 4), [packageManager.executable, "exec", "eslint", "--config"])
  assert.deepEqual(argv.slice(5, 7), ["--max-warnings", "0"])
  assert.equal(argv.length, 9)
  assert.equal(argv.at(-1), "local/*.js")
  return argv.slice(3)
}

export function scriptPlan(file, tool = Shell) {
  const script = Input.file(file), args = ["a b", "", "--last"]
  const { argv } = plan(tool.Test({ script, args }))
  assert.deepEqual(argv, [tool.scriptInterpreterToken(file), tool.scriptToken(file), ...args])
  return argv
}

export function* fixtures() {
  let seed = 0x2967d057
  function pick(values) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return values[(seed >>> 8) % values.length]
  }
  const parts = ["app", "app2", "x.bash", "x.sh", "δ", "space dir", "lib", "src", "pkg-3"]
  // Keep lookalike siblings even if the seeded sample changes.
  yield {
    dirs: ["a", "app"],
    config: ["a", "app2", "eslint.config.mjs"],
    source: ["a", "app", "selected", "*.js"],
    file: "x.bash/run.mjs"
  }
  yield {
    dirs: ["a", "app2"],
    config: ["a", "eslint.config.mjs"],
    source: ["a", "app", "selected", "*.js"],
    file: "x.sh/run"
  }
  for (let i = 0; i < 128; i++) {
    const dirs = Array.from({ length: i % 7 }, () => pick(parts))
    const branch = () => [
      ...dirs.slice(0, pick([0, dirs.length, Math.floor(dirs.length / 2)])),
      ...pick([[], [pick(parts)], [pick(parts), pick(parts)]])
    ]
    const config = [...branch(), "eslint.config.mjs"]
    const source = [...branch(), "selected", "**", "*.js"]
    const file = [
      ...dirs,
      pick(parts) + i + pick([".bash", ".sh", ".mjs", ".sh.bash", ".BASH", ".bash.js", ".bash.sh"])
    ].join("/")
    yield { dirs, config, source, file }
  }
}
