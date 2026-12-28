// Code a person adds to flow.ts survives canvas and agent edits, or the edit is refused.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { readCatalog } from "./catalog.mjs"
import { SessionCore } from "./session-core.mjs"
import { hunks, mergeCode, topLevelNames } from "./site/code-merge.mjs"
import { actionSource, carryCode, codeProblem, exportTypeScript, generatedTypeScript, installPrompt, typeScriptFile, unmergedTypeScript } from "./site/codegen.mjs"
import { block, problem, readDraft, templates, walk } from "./site/flow.mjs"
import { codeEdit } from "./site/instruction-edit.mjs"
import { patternFlow } from "./site/patterns.mjs"
import { applyAddBlock, applyDeleteBlock, applyMoveBlock, applyUpdateBlock, keepCode, normalizeFlow } from "./site/workflow-ops.mjs"
import { liveDefinition } from "./site/live.mjs"

const helper = [
  "// Follow the helper's own imports, not only the test's.",
  "export function closure(entry: string, read: (path: string) => string[]): string[] {",
  "  const seen = new Set([entry])",
  "  for (const path of seen) for (const next of read(path)) seen.add(next)",
  "  return [...seen].sort()",
  "}",
  ""
].join("\n")
const mark = "export const ReviewChanges = Action.make("
const addBefore = (source, anchor, text) => {
  assert.equal(source.split(anchor).length, 2)
  return source.replace(anchor, () => text + anchor)
}
// Save flow.ts the way the Code view does.
const save = (flow, draft) => {
  const { changes, code } = codeEdit(flow, draft)
  const next = structuredClone(flow)
  const originals = [...walk(flow.steps)]
  ;[...walk(next.steps)].forEach((step, i) => { step.text = changes.get(originals[i]) ?? step.text })
  if (code) next.code = code
  else delete next.code
  return readDraft(JSON.stringify(next))
}
const withHelper = () => {
  const flow = templates.review()
  const source = exportTypeScript(flow)
  return save(flow, source.replace("const FlowState = ", () => helper + "const FlowState = "))
}
const plain = ({ code, ...flow }) => flow
// Code that stops compiling when the review step goes.
const withUse = (anchor = "const FlowState = ") => {
  const flow = templates.review()
  return save(flow, addBefore(exportTypeScript(flow), anchor, "export const mine = () => ReviewChanges\n\n"))
}

test("a helper added in Code survives canvas edits to its neighbors byte for byte", () => {
  let flow = withHelper()
  assert.ok(exportTypeScript(flow).includes(helper))
  flow = applyUpdateBlock(flow, { nodeIndex: 1, text: "Follow imports through every helper." }).flow
  flow = applyAddBlock(flow, { kind: "agent", name: "Explain the rerun", role: "Reviewer", text: "Name the file that changed." }).flow
  flow = applyMoveBlock(flow, { nodeIndex: 1, targetIndex: 2, afterNodeIndex: 2 }).flow
  assert.equal(codeProblem(flow), undefined)
  const source = exportTypeScript(flow)
  assert.ok(source.includes(helper))
  assert.ok(source.includes("Follow imports through every helper."))
  assert.ok(source.includes("export const ExplainTheRerun = Action.make("))
  assert.equal(source.replace(helper, ""), generatedTypeScript(plain(flow)))
})

test("an edit that would rewrite, orphan or shadow custom code is refused with its line", () => {
  const review = templates.review()
  // The person wired their helper into a generated line.
  const text = JSON.stringify(review.steps[0].text)
  const wired = save(review, exportTypeScript(review).replace("instruction: " + text, () => `instruction: rule(${text})`))
  const line = exportTypeScript(wired).split("\n").findIndex(row => row.includes("rule(")) + 1
  assert.match(codeProblem(applyUpdateBlock(wired, { nodeIndex: 1, text: "Rewritten." }).flow), new RegExp(`your code at flow\\.ts line ${line}\\.$`))
  assert.throws(() => exportTypeScript(applyUpdateBlock(wired, { nodeIndex: 1, text: "Rewritten." }).flow), /would change your code/)

  // The helper calls an action by its generated name.
  const uses = save(review, addBefore(exportTypeScript(review), "const FlowState = ", "export const reviewed = () => ReviewChanges.name\n"))
  const renamed = applyUpdateBlock(uses, { nodeIndex: 1, name: "Check imports" }).flow
  assert.match(codeProblem(renamed), /^Your code uses ReviewChanges at flow\.ts line \d+\. This edit removes ReviewChanges\.$/)
  // Naming it in a comment or a string is not a use.
  const mentions = save(review, addBefore(exportTypeScript(review), "const FlowState = ", '// ReviewChanges\nconst label = "ReviewChanges"\n'))
  assert.equal(codeProblem(applyUpdateBlock(mentions, { nodeIndex: 1, name: "Check imports" }).flow), undefined)

  // A new step would declare the helper's name a second time.
  const owns = save(review, addBefore(exportTypeScript(review), "const FlowState = ", "const FollowImports = 1\n"))
  const clash = applyAddBlock(owns, { kind: "agent", name: "Follow imports", role: "Reviewer", text: "Follow them." }).flow
  assert.match(codeProblem(clash), /^Your code already declares FollowImports at flow\.ts line \d+\./)
})

test("Code splits instructions from custom code, and removing the code restores the generated file", () => {
  const flow = templates.review()
  const source = exportTypeScript(flow)
  const next = "Read each helper the test imports."
  const both = addBefore(source, "const FlowState = ", helper).replace(JSON.stringify(flow.steps[0].text), JSON.stringify(next))
  const saved = save(flow, both)
  assert.equal(saved.steps[0].text, next)
  assert.deepEqual(typeScriptFile(saved).owned.length, helper.split("\n").length - 1)
  // The canvas now owns the instruction, so it stays editable there.
  assert.equal(codeProblem(applyUpdateBlock(saved, { nodeIndex: 1, text: "Another." }).flow), undefined)
  const removed = save(saved, exportTypeScript(saved).replace(helper, ""))
  assert.equal(removed.code, undefined)
  assert.throws(() => codeEdit(flow, "  \n"), /empty/)
  // Windows line endings are not an edit.
  assert.equal(save(flow, source.replaceAll("\n", "\r\n")).code, undefined)
})

test("source locations, drafts, the prompt and an agent's full replacement keep custom code", () => {
  const flow = withHelper()
  const { source, line } = actionSource(flow, flow.steps[0])
  assert.ok(source.split("\n")[line - 1].startsWith(mark))
  assert.deepEqual(readDraft(JSON.stringify(flow)), flow)
  assert.deepEqual(normalizeFlow(flow).code, flow.code)
  assert.deepEqual(keepCode(normalizeFlow(plain(flow)), flow).code, flow.code)
  const prompt = installPrompt(flow)
  assert.ok(prompt.includes(helper) && prompt.includes("keep the added lines exactly") && !prompt.includes("No code is bundled"))
  assert.ok(installPrompt(templates.review()).includes("No code is bundled"))
  for (const code of [null, "x", {}, { base: "a" }, { base: "a", edited: "a" }, { base: "a", edited: "b\0" }, { base: "a", edited: "b".repeat(64_001) }]) {
    assert.throws(() => readDraft(JSON.stringify({ ...templates.review(), code })))
  }
})

test("an agent session keeps custom code across edits, and a full replacement, and refuses a conflict", async () => {
  const store = new Map()
  const core = new SessionCore({
    get: async key => store.get(key),
    put: async (key, value) => { store.set(key, structuredClone(value)) },
    deleteAll: async () => store.clear()
  }, { getSockets: () => [], isAuthenticated: () => false, markAuthenticated() {} })
  const initialFlow = withHelper()
  await core.init({ sessionId: "code", initialFlow, seededByAgent: true })
  const run = (command, args) => core.exclusive(async () => core.executeOffline(await core.loadRecord(), command, args))
  const current = async () => (await core.loadRecord()).flow
  assert.deepEqual((await current()).code, initialFlow.code)
  await run("update_block", { nodeIndex: 1, text: "Name the changed helper." })
  await run("add_block", { kind: "output", name: "Explain reuse", text: "Say which inputs matched." })
  assert.ok(exportTypeScript(await current()).includes(helper))
  await run("set_workflow", { flow: plain(await current()) })
  assert.ok(exportTypeScript(await current()).includes(helper))
  // An agent can replace the steps. It cannot replace the code or grant the skill more permissions.
  const theirs = { ...save(plain(await current()), exportTypeScript(plain(await current())) + "// Not the person's.\n"), skill: { allowedTools: "Bash" } }
  assert.ok(theirs.code)
  await run("set_workflow", { flow: theirs })
  const { code, skill } = await current()
  assert.ok(code.edited.includes(helper) && !code.edited.includes("Not the person"))
  assert.deepEqual(skill, initialFlow.skill)
})

test("an agent session refuses an edit that orphans custom code and changes nothing", async () => {
  const store = new Map()
  const core = new SessionCore({
    get: async key => store.get(key),
    put: async (key, value) => { store.set(key, structuredClone(value)) },
    deleteAll: async () => store.clear()
  }, { getSockets: () => [], isAuthenticated: () => false, markAuthenticated() {} })
  await core.init({ sessionId: "held", initialFlow: withUse(), seededByAgent: true })
  const run = (command, args) => core.exclusive(async () => core.executeOffline(await core.loadRecord(), command, args))
  const held = (await core.loadRecord()).flow
  await assert.rejects(run("delete_block", { nodeIndex: 1 }), { code: "code_conflict", message: /Your code uses ReviewChanges/ })
  assert.deepEqual((await core.loadRecord()).flow, held)
})

test("a conflict names the line on screen, after edits above it moved it", () => {
  const flow = withUse("/** Condition: ")
  const next = applyAddBlock(flow, { kind: "agent", name: "Read the diff first", role: "Reader", text: "Read it.", index: 0 }).flow
  assert.equal(carryCode(flow, next), undefined)
  const line = exportTypeScript(next).split("\n").findIndex(row => row.includes("export const mine")) + 1
  assert.notEqual(line, exportTypeScript(flow).split("\n").findIndex(row => row.includes("export const mine")) + 1)
  const gone = applyDeleteBlock(next, { nodeIndex: 2 }).flow
  assert.match(carryCode(next, gone), new RegExp("ReviewChanges at flow\\.ts line " + line + "\\."))
  assert.deepEqual(gone.code, next.code)
})

test("a conflict from before an edit does not block it, and the file can be repaired", () => {
  const stuck = applyDeleteBlock(withUse(), { nodeIndex: 1 }).flow
  stuck.steps[0].name = "Decide"
  assert.match(codeProblem(stuck), /ReviewChanges/)
  const next = applyAddBlock(stuck, { kind: "output", name: "Report", text: "Say what changed." }).flow
  assert.equal(carryCode(stuck, next), undefined)
  // Both the person's line and the new step are in the file to repair.
  const { source } = unmergedTypeScript(next)
  assert.ok(source.includes("export const mine") && source.includes("export const Report"))
  const fixed = save(next, source.replace("export const mine = () => ReviewChanges\n", "export const mine = 1\n"))
  assert.equal(codeProblem(fixed), undefined)
  assert.ok(exportTypeScript(fixed).includes("export const mine = 1"))
  // Where both changed one line, the person's is shown.
  const base = "one\ntwo\nthree", mine = { base, edited: "one\nmine\nthree" }
  assert.throws(() => mergeCode(mine, "zero\none\ntheirs\nthree"), { name: "CodeConflict" })
  assert.equal(mergeCode(mine, "zero\none\ntheirs\nthree", { keepMine: true }).source, "zero\none\nmine\nthree")
})

test("an edit made while the flow was incomplete is not blamed on the next one", () => {
  const flow = withUse()
  const open = applyDeleteBlock(flow, { nodeIndex: 1 }).flow
  open.steps.push({ ...open.steps[0], name: "Open", lists: [[], []] })
  assert.ok(problem(open))
  assert.equal(carryCode(flow, open), undefined)
  const filled = readDraft(JSON.stringify({ ...open, steps: open.steps.slice(0, -1) }))
  assert.match(carryCode(open, filled), /^An earlier edit no longer fits your code\..*ReviewChanges/)
})

test("deleted generated lines are reported", () => {
  const flow = templates.review()
  const source = exportTypeScript(flow)
  const row = source.split("\n").findIndex(line => line === "  success: Schema.String")
  assert.ok(row > 0)
  const custom = save(flow, source.split("\n").filter((_, i) => i !== row).join("\n"))
  const { owned, cut } = typeScriptFile(custom)
  assert.deepEqual([owned, cut], [[], [row]])
})

test("every pattern keeps code added between declarations through add, edit and delete", () => {
  const cards = readCatalog(readFileSync(new URL("./site/index.html", import.meta.url), "utf8")).sections.flatMap(section => section.items)
  let seed = 7, checked = 0, refused = 0
  const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  for (const card of cards) {
    const flow = readDraft(JSON.stringify(patternFlow(card)))
    if (problem(flow) || liveDefinition(flow)) continue
    const lines = generatedTypeScript(flow).split("\n")
    // Any blank line outside the leading comment separates two declarations.
    const gaps = lines.flatMap((line, i) => line === "" && i < lines.length - 1 ? [i + 1] : [])
    const at = gaps[random(gaps.length)]
    const added = `const custom${checked} = (value: string) => value.trim()`
    const custom = save(flow, [...lines.slice(0, at), added, "", ...lines.slice(at)].join("\n"))
    const first = 1 + random(custom.steps.length)
    const edits = [
      applyUpdateBlock(custom, { nodeIndex: 1, text: "Use the changed helper." }).flow,
      applyAddBlock(custom, { kind: "agent", name: "Explain reuse", role: "Reviewer", text: "Say why.", index: first }).flow,
      ...(custom.steps.length > 1 ? [applyDeleteBlock(custom, { nodeIndex: 1 }).flow] : [])
    ]
    for (const next of edits) {
      if (problem(next)) continue
      checked++
      const issue = codeProblem(next)
      if (issue) { refused++; continue }
      const { source, owned } = typeScriptFile(next)
      const rows = source.split("\n"), own = new Set(owned)
      assert.ok(owned.some(n => rows[n - 1] === added), card.name)
      assert.equal(rows.filter((_, i) => !own.has(i + 1)).join("\n"), generatedTypeScript(plain(next)), card.name)
    }
  }
  assert.ok(checked > 100, String(checked))
  assert.equal(refused, 0)
})

test("merging is exact for random edits: added lines, untouched lines and conflicts", () => {
  let seed = 11
  const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  for (let round = 0; round < 400; round++) {
    const base = Array.from({ length: 6 + random(12) }, (_, i) => random(3) ? "line " + i : "}")
    const change = tag => base.flatMap((line, i) => [...(random(6) ? [] : [tag + " add " + i]), ...(random(8) ? [line] : random(2) ? [tag + " set " + i] : [])])
    const mine = change("mine"), theirs = change("theirs")
    for (const target of [mine, theirs]) {
      const out = []
      let at = 0
      for (const hunk of hunks(base, target)) { out.push(...base.slice(at, hunk.start), ...hunk.lines); at = hunk.end }
      assert.deepEqual([...out, ...base.slice(at)], target)
    }
    if (mine.join("\n") === base.join("\n")) continue
    let merged
    try { merged = mergeCode({ base: base.join("\n"), edited: mine.join("\n") }, theirs.join("\n")) } catch (error) {
      assert.equal(error.name, "CodeConflict")
      continue
    }
    const rows = merged.source.split("\n")
    for (const line of mine.filter(line => line.startsWith("mine"))) assert.ok(rows.includes(line))
    for (const line of theirs.filter(line => line.startsWith("theirs"))) assert.ok(rows.includes(line))
    assert.equal(merged.lines.length, theirs.length)
  }
})

test("code between two declarations outlives both, but code inside a comment does not", () => {
  const base = "one\n\n/** a */\nconst A = 1\n\n/** b */\nconst B = 2\n\nlast"
  const without = "one\n\nlast"
  const { source, owned } = mergeCode({ base, edited: base.replace("/** b */", "const mine = 0\n\n/** b */") }, without)
  assert.equal(source, "one\n\nconst mine = 0\n\nlast")
  assert.deepEqual(owned, [3, 4])
  const doc = "one\n\n/** a\n\n b */\nconst A = 1\n\nlast"
  assert.throws(() => mergeCode({ base: doc, edited: doc.replace(" b */", " mine\n b */") }, without), /flow\.ts line 5\./)
})

test("names come from declarations and imports, not from comments or strings", () => {
  const names = topLevelNames('import * as Flow from "@smthrs/flow"\nimport { a, type B as C } from "x"\n/* const no = 1 */\nexport async function go() {}\nconst text = "const nope = 1"\n  const inner = 1\n')
  assert.deepEqual([...names].sort(), ["C", "Flow", "a", "go", "text"])
})
