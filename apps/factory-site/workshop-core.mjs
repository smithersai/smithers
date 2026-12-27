import { workspace } from "./lab/index.mjs"
import { FlowEngine } from "@smthrs/engine"
import { Action, Flow, Interpreter } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Digest from "effect/crypto/Digest"
import * as SecureRandom from "effect/crypto/SecureRandom"
import { contracts, generate, exercise } from "./workshop-source.mjs"

const Check = Action.make("factory/CheckProfile", {
  payload: { profile: Schema.String, input: Schema.String },
  success: Schema.String,
  error: Schema.String
})
const CheckPair = Flow.make("factory/Compare", {
  payload: { first: Schema.String, second: Schema.String, input: Schema.String },
  success: Schema.Struct({ base: Schema.String, alternate: Schema.String }),
  error: Schema.String,
  body: Node.capture({ version: "factory/check/1" }, ({ first, second, input }) =>
    Node.all({
      base: Check.call({ profile: first, input }),
      alternate: Check.call({ profile: second, input })
    })
  )
})

export function createWorkshop(recordings, clients, guides = {}) {
  let validateWorkspace
  const impl = Check.toLayer(({ profile, input }) =>
    Effect.tryPromise({
      try: async () => {
        const { id, original, settings, expected } = JSON.parse(input)
        const client = clients[id + "/" + profile][original ? 0 : 1](settings)
        const start = performance.now()
        const checks = await exercise(profile, client, expected)
        const workspace = validateWorkspace ? await validateWorkspace(id, profile, original, settings) : null
        return JSON.stringify({ checks, workspace, ms: Math.round((performance.now() - start) * 100) / 100 })
      },
      catch: (e) => String(e)
    })
  )
  const runtime = Interpreter.layerWithImplementations(CheckPair, impl).pipe(
    Layer.provideMerge(FlowEngine.layerMemory),
    Layer.provideMerge(Layer.merge(Digest.layerWebCrypto, SecureRandom.layerWebCrypto))
  )
  async function pair(id, original, settings, expected) {
    const [a, b] = recordings[id].variants
    const executionId = crypto.randomUUID()
    const input = JSON.stringify({ id, original, settings, expected })
    const result = await Effect.runPromise(
      CheckPair.execute({ first: a.profile, second: b.profile, input }, { executionId }).pipe(Effect.provide(runtime))
    )
    const profiles = [JSON.parse(result.base), JSON.parse(result.alternate)]
    return {
      executionId,
      checks: profiles.map((p) => p.checks),
      durations: profiles.map((p) => p.ms),
      workspaces: profiles.map((p) => p.workspace)
    }
  }

  function start(id) {
    if (!Object.hasOwn(recordings, id)) throw Error("Unknown product")
    return { id, revision: recordings[id].revision, accepted: [], runs: [] }
  }
  const agents = ["Codex", "Claude Code", "Gemini", "Other MCP"]
  const actions = ["inspect", "search", "reproduce", "edit", "test", "review", "document"]
  function playbook(book) {
    return lookup(book, head(book))?.steps ?? []
  }
  const head = (book) => book.accepted.at(-1) ?? book.revision
  const lookup = (book, key) => book.runs.find((r) => r.key === key)
  const current = (book) => lookup(book, head(book))?.stack ?? []
  function settings(id, stack) {
    const values = Object.fromEntries(Object.entries(contracts[id]).map(([key, [, base]]) => [key, base]))
    for (const rule of stack) Object.assign(values, rule.set)
    return values
  }
  function files(id, stack, original = false) {
    return recordings[id].variants.map((v) =>
      original ? v.steps.map(({ id, path, text }) => ({ id, path, text })) : generate(id, v, settings(id, stack))
    )
  }
  function preview(book, proposal) {
    const { id, revision, accepted } = book
    if (start(id).revision !== revision || proposal.base !== head(book))
      throw Error("Stale base. Review the latest accepted rules and rebuild.")
    const { op, reason, key, value, index } = proposal
    if (typeof reason !== "string" || !reason.trim() || reason.length > 240)
      throw Error("Describe the decision in 1–240 characters.")
    const input = { base: proposal.base, op, reason: reason.trim() }
    if (proposal.issue !== undefined) {
      if (!Number.isSafeInteger(proposal.issue) || proposal.issue < 1 || proposal.issue > 999999999)
        throw Error("Choose a positive issue number")
      input.issue = proposal.issue
    }
    let steps = playbook(book)
    if (proposal.steps !== undefined) {
      if (op !== "change" || !Array.isArray(proposal.steps) || proposal.steps.length > 32)
        throw Error("Choose up to 32 steps")
      steps = proposal.steps.map(({ action, agent }) => {
        if (!actions.includes(action) || !agents.includes(agent)) throw Error("Unknown assignment")
        return { action, agent }
      })
      input.steps = steps
    }
    const stack = structuredClone(current(book))
    const previous = settings(id, stack)
    const sources = [accepted.length + 1]
    const at = () => {
      if (!Number.isInteger(index) || !stack[index]) throw Error("Choose a rule")
      input.index = index
      return stack[index]
    }
    let reversal = []
    if (op === "change") {
      if (
        typeof key !== "string" ||
        !Object.hasOwn(contracts[id], key) ||
        !Number.isSafeInteger(value) ||
        value < 1 ||
        value > contracts[id][key][2]
      )
        throw Error("Choose a valid rule and integer")
      Object.assign(input, { key, value })
      const decisions = accepted.map((k) => lookup(book, k)).filter((r) => r.input.key === key)
      if (previous[key] !== value && decisions.some((r) => r.input.value === value)) {
        reversal = decisions.slice(decisions.findLastIndex((r) => r.input.value === value)).map((r) => r.key)
      }
      stack.push({ set: { [key]: value }, sources })
    } else if (op === "restore") {
      if (!Number.isInteger(index) || index < 0 || index > accepted.length) throw Error("Unknown revision")
      input.index = index
      steps = lookup(book, accepted[index - 1])?.steps ?? []
      stack.splice(0, stack.length, ...structuredClone(lookup(book, accepted[index - 1])?.stack ?? []))
    } else if (op === "fold") {
      if (stack.length < 2) throw Error("Accept another decision first")
      const set = Object.assign({}, ...stack.map((r) => r.set))
      stack.splice(0, stack.length, { set, sources: stack.flatMap((r) => r.sources) })
    } else if (op === "split") {
      const rule = at()
      if (Object.keys(rule.set).length < 2) throw Error("Select a rule with multiple settings")
      stack.splice(index, 1, ...Object.entries(rule.set).map(([k, v]) => ({ set: { [k]: v }, sources: rule.sources })))
    } else if (op === "up") {
      const rule = at()
      if (!index) throw Error("Already first")
      stack.splice(index, 1)
      stack.splice(index - 1, 0, rule)
    } else if (op === "remove") {
      const removed = at()
      stack.splice(index, 1)
      if (stack.length) stack[0].sources.push(...removed.sources)
    } else throw Error("Unknown operation")
    if (stack.length > 32) throw Error("Combine earlier rules before adding another.")
    for (const rule of stack) rule.sources = [...new Set(rule.sources)].sort((a, b) => a - b)
    const next = settings(id, stack)
    const before = files(id, current(book), !current(book).length)
    const after = files(id, stack, !stack.length)
    const patches = after.map((profile, i) => profile.filter((s, j) => s.text !== before[i][j].text).map((s) => s.path))
    const rewrite = !["change", "restore"].includes(op)
    if (rewrite && patches.flat().length)
      throw Error("This rewrite changes generated bytes. Propose a behavior change instead.")
    if (op === "change" && id === "smithers" && key === "jobs" && value > next.ceiling)
      throw Error("The approved ceiling is " + next.ceiling + ". Raise it before requesting more workers.")
    return { stack, steps, input, previous, next, before, after, patches, rewrite, reversal }
  }

  async function measure(id, stack, expected) {
    const started = performance.now()
    const pairSettings = files(id, stack, !stack.length).map((steps) =>
      JSON.parse(steps.find((s) => s.id === "rules").text)
    )
    const result = await pair(id, !stack.length, pairSettings[0], expected)
    return {
      ...result,
      ms: Math.round((performance.now() - started) * 100) / 100,
      passed: result.workspaces.every((w) => !w || !w.failure) && result.checks.flat().every(([, a, b]) => a === b)
    }
  }
  async function verify(book, proposal, host) {
    core.lab.canWrite(book)
    const p = preview(book, proposal)
    const { id, revision } = book
    const key = await hash(["workshop/1", id, revision, p.input])
    if (book.accepted.length >= 512) throw Error("Branch limit reached. Export this branch before starting another.")
    const existing = lookup(book, key)
    if (existing) return existing
    const time = new Date().toISOString()
    const prefixes = []
    if (p.rewrite)
      for (let i = 1; i < p.stack.length; i++) {
        const prefix = p.stack.slice(0, i)
        const result = await measure(id, prefix, settings(id, prefix))
        if (!result.passed) throw Error("First broken intermediate rule #" + i)
        prefixes.push(result)
      }
    // Reuse only the exact previous output with an identical behavioral contract.
    // A new candidate always runs cold, including during human approval.
    const parent = lookup(book, head(book))
    const same = parent?.after.passed && JSON.stringify(p.previous) === JSON.stringify(p.next)
    const before = same ? { ...parent.after, reused: parent.key } : await measure(id, current(book), p.next)
    const after = await measure(id, p.stack, p.next)
    const digests = await Promise.all(
      p.after.map((profile, i) =>
        Promise.all(
          profile.map(async (s, j) => {
            const from = recordings[id].variants[i].steps[j]
            const sha = await hash(s.text)
            return {
              path: s.path,
              sha,
              kind: sha === from.sha256 ? "pinned" : "generated",
              changed: p.patches[i].includes(s.path)
            }
          })
        )
      )
    )
    const output = await hash(digests.map((group) => group.map(({ path, sha }) => [path, sha])))
    const run = {
      key,
      time,
      host,
      output,
      input: p.input,
      stack: p.stack,
      steps: p.steps,
      reversal: p.reversal,
      before,
      after,
      prefixes,
      digests
    }
    return { ...run, receipt: await hash(run) }
  }
  function record(book, run) {
    if (lookup(book, run.key)) return book
    if (run.input.base !== head(book)) throw Error("Stale result")
    return { ...book, runs: [...book.runs, run] }
  }
  async function approve(book, key, receipt) {
    const run = lookup(book, key)
    if (!run || run.receipt !== receipt || !run.after.passed || run.input.base !== head(book))
      throw Error("Stale or unverified proposal")
    const { receipt: saved, ...bytes } = run
    if ((await hash(bytes)) !== saved) throw Error("Evidence changed")
    // Recreate from intent with a fresh engine. Imported bytes or check flags
    // alone cannot authorize a release.
    const check = await verify({ ...book, runs: book.runs.filter((r) => r.key !== key) }, run.input, "recheck")
    if (
      check.key !== key ||
      JSON.stringify(check.steps) !== JSON.stringify(run.steps) ||
      check.output !== run.output ||
      !check.after.passed ||
      JSON.stringify(check.stack) !== JSON.stringify(run.stack)
    )
      throw Error("Recheck failed")
    await core.lab.guard(book, run)
    return { ...book, accepted: [...book.accepted, key] }
  }
  function exportRecipe(book) {
    return {
      schema: "smithers/rules/1",
      id: book.id,
      revision: book.revision,
      decisions: book.accepted.map((k) => {
        const { input, output } = lookup(book, k)
        return { input, output }
      })
    }
  }
  async function replay(recipe) {
    let book = start(recipe.id)
    if (
      recipe.schema !== "smithers/rules/1" ||
      recipe.revision !== book.revision ||
      !Array.isArray(recipe.decisions) ||
      recipe.decisions.length > 512
    )
      throw Error("Wrong recipe version or generator pin")
    for (const { input, output } of recipe.decisions) {
      const run = await verify(book, input, "replay")
      if (!run.after.passed || run.output !== output) throw Error("Output mismatch during replay")
      book = record(book, run)
      book = { ...book, accepted: [...book.accepted, run.key] }
    }
    return book
  }
  async function recheck({ id, settings: values, original }) {
    const stack = original ? [] : [{ set: values }]
    const profiles = files(id, stack, original)
    const hashes = await Promise.all(
      profiles.map((files) => Promise.all(files.map(async (file) => [file.path, await hash(file.text)])))
    )
    const { executionId, checks } = await measure(id, stack, settings(id, stack))
    return { output: await hash(hashes), executionId, checks }
  }
  const core = {
    agents,
    actions,
    playbook,
    recheck,
    hostCheck: (fn) => {
      validateWorkspace = fn
    },
    start,
    head,
    lookup,
    current,
    settings,
    files,
    preview,
    verify,
    record,
    approve,
    contracts,
    exportRecipe,
    replay
  }
  core.lab = workspace(
    core,
    (id, profile, stack) => {
      const pair = clients[id + "/" + profile]
      if (!Array.isArray(pair)) throw Error("Unknown client profile")
      return pair[stack.length ? 1 : 0](settings(id, stack))
    },
    hash,
    guides
  )
  return core
}

async function hash(value) {
  const bytes = new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value))
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (n) =>
    n.toString(16).padStart(2, "0")
  ).join("")
}
