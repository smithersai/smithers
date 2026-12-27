import * as attention from "./attention.mjs"
import { capture, captureForm } from "./examples.mjs"
import * as intake from "./intake.mjs"
import * as outputs from "./outputs.mjs"
import * as catalog from "./catalog.mjs"
import * as rulings from "./rulings.mjs"
import * as steering from "./steering.mjs"
import * as dispatch from "./dispatch.mjs"
import * as environments from "./environments.mjs"
import * as coverage from "./coverage.mjs"
import * as sequences from "./sequences.mjs"
import * as costs from "./costs.mjs"
import * as simplify from "./simplify.mjs"

const areas = {
  intake: ["Suggestions", intake],
  outputs: ["Edit outputs", outputs],
  rulings: ["Decisions", rulings],
  simplify: ["Simplify", simplify],
  sequences: ["Behavior tests", sequences],
  coverage: ["Reviews", coverage],
  catalog: ["Workflows", catalog],
  dispatch: ["Queue", dispatch],
  steering: ["Control room", steering],
  environments: ["Workspaces", environments],
  costs: ["Benchmarks", costs]
}
const labels = Object.fromEntries(Object.entries(areas).map(([key, [label]]) => [key, label]))
const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
function area(key) {
  if (typeof key !== "string" || !Object.hasOwn(areas, key)) throw Error("Unknown workspace tool")
  return areas[key][1]
}
function bounded(value, max, message) {
  if (
    !value ||
    Array.isArray(value) ||
    typeof value !== "object" ||
    new TextEncoder().encode(JSON.stringify(value)).length > max
  )
    throw Error(message)
}
export function workspace(core, clientFor, hash, guides = {}) {
  function context(book, human) {
    const id = book.id
    return {
      book,
      core,
      id,
      base: core.head(book),
      human,
      now: new Date().toISOString(),
      uid: crypto.randomUUID(),
      esc,
      hash,
      client: (profile, stack) => clientFor(id, profile, stack)
    }
  }
  function read(book, name) {
    const version = book.lab?.version ?? 0
    const snapshot = { base: core.head(book), version, tools: labels }
    if (name === undefined) return snapshot
    area(name)
    const details =
      name === "steering"
        ? { question: attention.question(context(book, false)) }
        : name === "dispatch"
          ? { updates: attention.updates(book) }
          : {}
    return { ...snapshot, ...details, guide: guides[name], state: book.lab?.[name] ?? {} }
  }
  async function guard(book, run) {
    for (const name of Object.keys(areas)) {
      const check = area(name).guard
      if (check && book.lab?.[name]) {
        try {
          await check(structuredClone(book.lab[name]), structuredClone(run), context(structuredClone(book), true))
        } catch (error) {
          throw Error(labels[name] + " · " + error.message)
        }
      }
    }
  }
  async function apply(book, { name, command, base, version }, human = false) {
    const tool = area(name)
    if (name !== "steering") canWrite(book)
    const snapshot = read(book, name)
    if (base !== snapshot.base || version !== snapshot.version)
      throw Error("Workspace changed. Refresh before continuing.")
    bounded(command, 262144, "Choose a command under 256 KiB.")
    if (typeof command.op !== "string") throw Error("Choose a workspace action")
    const ctx = context(structuredClone(book), human)
    attention.preflight(name, command, ctx)
    const prior = structuredClone(snapshot.state)
    let response
    if (name === "sequences" && command.op === "capture") {
      if (!human) throw Error("A maintainer must capture an expectation")
      const added = await sequences.apply(prior, capture(ctx, command.key, command.profile), ctx)
      response = await sequences.apply(
        added.state,
        { op: "run", id: added.result.id },
        { ...ctx, uid: crypto.randomUUID() }
      )
    } else if (name === "intake" && command.op === "try") {
      if (!human) throw Error("Preview this example in your browser")
      const input = {
        base,
        op: "change",
        key: command.key,
        value: Number(command.value),
        reason: "Preview a suggestion"
      }
      const run = await core.verify(book, input, "Reporter preview")
      response = {
        state: prior,
        message: run.after.passed ? "Preview passed" : "Preview failed",
        result: { before: run.before.checks, checks: run.after.checks }
      }
    } else {
      response = await tool.apply(prior, command, ctx)
    }
    const { state, message, proposal, result, download } = response
    bounded(state, 262144, "This tool needs more than 256 KiB. Archive older work first.")
    if (
      download &&
      (!/^[A-Za-z0-9_.-]{1,170}\.(json|md|txt|patch)$/.test(download.name) || typeof download.text !== "string")
    )
      throw Error("Choose a plain text or JSON download")
    let updated = book,
      run
    if (proposal) {
      run = await core.verify(
        book,
        { ...proposal, base, op: name === "simplify" ? "remove" : "change" },
        human ? "Workspace" : "MCP"
      )
      updated = core.record(book, run)
    }
    const stamp = {
      name,
      op: command.op.slice(0, 64),
      at: ctx.now,
      actor: human ? "Maintainer" : "MCP",
      base,
      version: version + 1,
      ...(run ? { key: run.key } : {})
    }
    const lab = {
      ...book.lab,
      version: version + 1,
      [name]: state,
      events: [...(book.lab?.events ?? []).slice(-99), stamp]
    }
    attention.track(lab, name, command, result, ctx)
    if (name === "intake" && command.op === "promote" && run) {
      if (run.output !== state.fixtures.at(-1).output) throw Error("Example output changed. Preview again.")
      lab.promotions = { ...book.lab?.promotions, [result.fixture]: run.key }
    }
    return {
      book: { ...updated, lab },
      reply: { base, version: lab.version, message, result, download, key: run?.key }
    }
  }
  async function render(book, name) {
    const ctx = context(book, true)
    const body = await area(name).render(read(book, name).state, ctx)
    return name === "sequences" ? captureForm(ctx) + body : attention.notice(name, ctx) + body
  }
  function canWrite(book) {
    if (book.lab?.steering) steering.assertOpen(book.lab.steering)
  }
  // Atomically deliver messages with a completed workflow step. A worker
  // cannot impersonate a maintainer or choose another task's inbox.
  async function boundary(book) {
    const state = book.lab?.steering
    const run = book.runs.at(-1)?.key
    if (!run || !state?.messages.some((m) => m.status === "queued" && m.task === state.task))
      return { book, messages: [] }
    const ctx = context(book, false)
    const { state: next, result } = await steering.apply(state, { op: "boundary", run, epoch: state.focus.epoch }, ctx)
    return {
      book: { ...book, lab: { ...book.lab, version: book.lab.version + 1, steering: next } },
      messages: result.messages
    }
  }
  return { labels, read, guard, apply, render, canWrite, boundary }
}
