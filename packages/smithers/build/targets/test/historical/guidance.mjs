import * as Schema from "effect/Schema"
import assert from "node:assert/strict"
import { Filegroup } from "../../src/Filegroup.ts"
import { declarationRejected } from "../../src/Target.ts"

function message(run) {
  try {
    run()
  } catch (error) {
    return error.message
  }
  assert.fail("accepted an invalid declaration")
}

export function schema(accepted, unknown) {
  const nested = Schema.Struct(Object.fromEntries(accepted.map((key) => [key, Schema.optional(Schema.String)])))
  const attrs = Schema.Struct({ build: nested })
  const build = Object.fromEntries(unknown.map((key) => [key, "value"]))
  return message(() => {
    try {
      attrs.make({ build }, { parseOptions: { onExcessProperty: "error", errors: "all" } })
    } catch (error) {
      throw declarationRejected("Probe", { path: "PACKAGE.ts", line: 17 }, error)
    }
  })
}

export function file(key) {
  return message(() => Filegroup({ srcs: [], [key]: "." }))
}

// A full edit matrix is small enough for the generated short ASCII keys.
function edits(a, b) {
  const m = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i + j))
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + Number(a[i - 1] !== b[j - 1]))
    }
  }
  return m[a.length][b.length]
}

export function observe() {
  let seed = 0xff58cf00
  const pick = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 8) % n
  }
  const traces = []
  for (let count = 1; count <= 16; count++) {
    const keys = ["cut", "cat", "cow", "Code", ...Array.from({ length: 12 }, (_, i) => "extra" + i)].slice(0, count)
    const mistakes = ["cot", "code", "x", "CAT", "cattt", "n", "zzz"]
    for (let i = 0; i < 8; i++) {
      const word = keys[pick(keys.length)]
      const pos = pick(word.length)
      const typo = word.slice(0, pos) + "Z" + word.slice(pos + pick(2))
      const bad = i === 0 ? mistakes : [typo]
      const text = schema(keys, bad)
      assert.match(text, /Probe declaration at PACKAGE.ts:17 is invalid/)
      const lines = text.split("\n").map((s) => s.trim()).filter((s) => s.startsWith("unknown property "))
      assert.equal(lines.length, Math.min(5, bad.length))
      for (const [j, line] of lines.entries()) {
        const key = bad[j]
        const eligible = keys.map((k, index) => [index, edits(key.toLowerCase(), k.toLowerCase())]).filter((
          [index, d]
        ) => d <= Math.max(1, Math.floor(Math.max(key.length, keys[index].length) / 3)))
        const best = [...eligible].sort((a, b) => a[1] - b[1])[0]
        const offer = best ? "did you mean \"" + keys[best[0]] + "\"? " : ""
        const listed = keys.slice(0, 12).join(", ") + (count > 12 ? ", and " + (count - 12) + " more" : "")
        assert.equal(line, "unknown property \"" + key + "\" at \"build\"; " + offer + "accepted: " + listed)
        const candidate = /did you mean "([^"]+)"/.exec(line)
        traces.push({ eligible, chosen: candidate ? keys.indexOf(candidate[1]) : -1 })
      }
    }
  }
  return traces
}
