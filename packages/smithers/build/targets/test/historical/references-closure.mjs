import assert from "node:assert/strict"
import { test } from "node:test"
import * as C from "../../src/internal/analysis/Closure.ts"
import * as R from "../../src/Reference.ts"

// Segment parser is independent of the production label regular expression.
function exactLabel(x) {
  if (typeof x !== "string" || x.length > 512 || !x.isWellFormed() || !x.startsWith("//")) return false
  const chunks = x.slice(2).split(":")
  if (chunks.length !== 2) return false
  const [path, name] = chunks,
    atom = (s) =>
      s.length > 0 &&
      [...s].every((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-".includes(c))
  return atom(name) && (path === "" || path.split("/").every((s) => atom(s) && s !== "." && s !== ".."))
}
test("exact label grammar differential: traversal, patterns, controls, malformed Unicode, boundary lengths", () => {
  const examples = [
    "//:a",
    "//a/b:c",
    "//.hidden:_",
    "//a/../b:x",
    "//./:x",
    "//...:x",
    "//:..",
    "//a:b\n",
    "//a:*",
    "//a:b:c",
    "//a//b:x",
    "//a/:x",
    "//:",
    "//:😀",
    "//:\ud800",
    "//:" + "a".repeat(509),
    "//:" + "a".repeat(510)
  ]
  let state = 90171
  const rand = (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return state % n
  }
  const alphabet = "abcXYZ019._-/:*\n\r\u0000é"
  for (let i = 0; i < 2500; i++) {
    examples.push("//" + Array.from({ length: rand(25) }, () => alphabet[rand(alphabet.length)]).join(""))
  }
  for (const x of examples) {
    if (exactLabel(x)) {
      const ref = R.label(x)
      assert.equal(ref.label, x)
      assert.equal(ref._tag, "Label")
      assert.ok(Object.isFrozen(ref))
    } else assert.throws(() => R.label(x), undefined, JSON.stringify(x))
  }
})
test("inert callable references remain callable without becoming thenables or prototype references", async () => {
  const make = (name) => Object.freeze({ _tag: "AgentRef", name })
  const constructor = (x) => ({ declaration: x }), surface = R.callableReferences(constructor, make)
  assert.deepEqual(surface({ a: 1 }), { declaration: { a: 1 } })
  assert.deepEqual(surface.luna, make("luna"))
  assert.ok(Object.isFrozen(surface.luna))
  assert.equal(surface.then, undefined)
  assert.equal(await surface, surface)
  assert.equal(surface.call, Function.prototype.call)
  assert.equal(surface.constructor, Function)
  for (const name of ["bad.name", "a b", "1agent"]) assert.equal(surface[name], undefined)
  Object.defineProperty(constructor, "owned", { value: 17 })
  assert.equal(surface.owned, 17)
})
const base = () => ({
  strategy: "typescript",
  entries: ["src/main.ts"],
  files: [{ path: "src/main.ts", digest: "1" }],
  packages: [],
  unresolved: [],
  dynamic: [],
  directories: ["assets/"]
})
test("portable closure invalidation respects path segments and open imports, including empty change sets", () => {
  const c = base()
  for (const path of ["src/main.ts", "assets", "assets/a", "assets/deep/new"]) {
    assert.equal(C.isAffectedBy(c, [path]), true, path)
  }
  for (const path of ["src/main.tsx", "assets-old/a", "asset/a", "other.ts"]) {
    assert.equal(C.isAffectedBy(c, [path]), false, path)
  }
  assert.equal(C.isAffectedBy(c, []), false)
  for (const kind of ["unresolved", "dynamic"]) {
    const open = { ...c, [kind]: [{ from: "src/main.ts", specifier: "unknown" }] }
    assert.equal(C.isComplete(open), false)
    assert.equal(C.isAffectedBy(open, []), true)
    assert.equal(C.isAffectedBy(open, ["unrelated"]), true)
  }
  assert.equal(C.isAffectedBy({ ...c, directories: ["."] }, ["brand/new.ts"]), true)
  assert.equal(C.isAffectedBy({ ...c, directories: undefined }, ["assets/a"]), false)
})
test("import closure adapter preserves unresolved and dynamic edges instead of falsely claiming complete", () => {
  const resolved = {
    files: [{ path: "a.ts", digest: "abc" }],
    packages: ["effect"],
    unresolved: [{ file: "a.ts", specifier: "missing" }],
    dynamic: [{ file: "a.ts", specifier: "computed" }]
  }
  const closure = C.closure(["a.ts"], resolved)
  assert.deepEqual(closure.unresolved, [{ from: "a.ts", specifier: "missing" }])
  assert.deepEqual(closure.dynamic, [{ from: "a.ts", specifier: "computed" }])
  assert.equal(C.isComplete(closure), false)
  assert.equal(C.isAffectedBy(closure, ["never-imported.ts"]), true)
  const closed = C.closure(["a.ts"], { ...resolved, unresolved: [], dynamic: [] }, "custom")
  assert.equal(closed.strategy, "custom")
  assert.equal(C.isAffectedBy(closed, ["never-imported.ts"]), false)
})
