/**
 * The factory verbs of `smithers-ci`: attach, status, inspect, check --unsafe, verify, queue, repairs, cache, sync,
 * watch, op, settings, hint, detach and `mcp --factory`, over the local factory.
 *
 * Global flags (`--repo`, `--line`, `--json`, `--key`, `--rev`, `--state-dir`) may come anywhere. Each write takes
 * an idempotency key (`--key`, or a new one) and the revision it read (`--rev`, or the current one). A local line has
 * no server to keep working once the command ends, so a command that starts work waits for it before it exits.
 *
 * Exit codes: `0` a read, an accepted or finished operation, or a positive wait; `1` a conclusive failure or a
 * conflict; `2` an invalid invocation; `3` unsupported or incomplete evidence; `4` denied, stale, cancelled or
 * unavailable.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import { randomUUID } from "node:crypto"
import { git } from "../adapters/Git.ts"
import { FactoryError } from "../api/Client.ts"
import { type LocalClient, open } from "../api/LocalHost.ts"
import { grantsOf, type Input, type Output, serveStdio } from "../api/McpStdio.ts"
import type { Method, Scope } from "../api/Schema.ts"
import type { ErrorBody, Operation, Patch } from "../api/Wire.ts"
import { percentToBps } from "../factory/Preferences.ts"
import {
  eventText,
  operationText,
  queueText,
  repairText,
  revisionText,
  settingsText,
  short,
  signalText,
  silenceText,
  statusText
} from "./FactoryText.ts"

/**
 * Where a command reads and writes.
 *
 * @category models
 * @since 1.0.0
 */
export interface Io {
  readonly stdout: Output
  readonly stderr: Output
  readonly stdin: Input
}

interface Parsed {
  readonly positional: ReadonlyArray<string>
  readonly flags: ReadonlyMap<string, string | true>
}

const VALUED = new Set([
  "--repo",
  "--line",
  "--key",
  "--rev",
  "--state-dir",
  "--history",
  "--epoch",
  "--after",
  "--limit",
  "--source",
  "--severity",
  "--reason",
  "--confidence",
  "--budget-minutes",
  "--throughput",
  "--ultra",
  "--cold-hours",
  "--settlement",
  "--context"
])

class Usage extends Error {}

const parse = (args: ReadonlyArray<string>): Parsed => {
  const positional: Array<string> = []
  const flags = new Map<string, string | true>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (!arg.startsWith("--")) {
      positional.push(arg)
      continue
    }
    const eq = arg.indexOf("=")
    const name = eq < 0 ? arg : arg.slice(0, eq)
    if (VALUED.has(name)) {
      const value = eq < 0 ? args[++i] : arg.slice(eq + 1)
      if (value === undefined) throw new Usage(`${name} needs a value.`)
      flags.set(name, value)
    } else flags.set(name, true)
  }
  return { positional, flags }
}

const text = (parsed: Parsed, name: string): string | undefined => {
  const value = parsed.flags.get(name)
  return typeof value === "string" ? value : undefined
}

const integer = (parsed: Parsed, name: string): number | undefined => {
  const value = text(parsed, name)
  if (value === undefined) return undefined
  if (!/^\d+$/.test(value)) throw new Usage(`${name} must be a whole number.`)
  return Number(value)
}

const EXIT: Readonly<Record<ErrorBody["code"], number>> = {
  invalid: 2,
  unauthenticated: 4,
  denied: 4,
  missing: 3,
  conflict: 1,
  stale: 4,
  expired: 4,
  unsupported: 3,
  locked: 4,
  limited: 4,
  unavailable: 4,
  incomplete: 3,
  failed: 1,
  unknown: 4
}

// Every verb waits for its operation: one still accepted or running after the wait did not finish.
const OPERATION_EXIT: Readonly<Record<Operation["state"], number>> = {
  accepted: 4,
  running: 4,
  done: 0,
  failed: 1,
  blocked: 3,
  unknown: 4
}

const operationExit = (operation: Operation): number => OPERATION_EXIT[operation.state]

const SETTINGS_FLAGS: ReadonlyArray<readonly [string, keyof Patch, (value: string) => unknown]> = [
  ["--confidence", "confidenceBps", (value) => percentToBps(value.replace(/%$/, "")) ?? Number.NaN],
  [
    "--budget-minutes",
    "budgetMinutes",
    (value) => (value === "none" ? null : /^\d+$/.test(value) ? Number(value) : value)
  ],
  ["--throughput", "throughput", (value) => value],
  ["--ultra", "ultra", (value) => value],
  ["--cold-hours", "coldHours", (value) => (/^\d+$/.test(value) ? Number(value) : value)],
  ["--settlement", "settlement", (value) => value],
  ["--context", "context", (value) => (value === "on" ? true : value === "off" ? false : value)]
]

const readAll = async (input: Input): Promise<string> => {
  const decoder = new TextDecoder()
  let out = ""
  for await (const chunk of input) out += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true })
  return out
}

/**
 * Run one factory invocation.
 *
 * @category commands
 * @since 1.0.0
 * @throws {never}
 */
export const runFactory = async (
  args: ReadonlyArray<string>,
  cwd: string,
  environment: Readonly<Record<string, string | undefined>>,
  io: Io,
  version = "0.0.0"
): Promise<number> => {
  let parsed: Parsed
  try {
    parsed = parse(args)
  } catch (error) {
    io.stderr.write(`smithers-ci: ${(error as Error).message}\n`)
    return 2
  }
  const json = parsed.flags.has("--json")
  const [verb, ...rest] = parsed.positional
  const stateDir = text(parsed, "--state-dir") ?? environment["SMITHERS_CI_STATE_DIR"]
  const base = {
    kind: "local" as const,
    cwd,
    environment,
    ...(stateDir === undefined ? {} : { stateDir }),
    ...(text(parsed, "--repo") === undefined ? {} : { repo: text(parsed, "--repo")! }),
    ...(text(parsed, "--line") === undefined ? {} : { line: text(parsed, "--line")! })
  }
  if (verb === "mcp") {
    const grants = grantsOf(args.filter((arg) => arg.startsWith("--allow-")))
    if (!grants.ok) {
      io.stderr.write(`smithers-ci: unknown grant ${grants.unknown}\n`)
      return 2
    }
    return serveMcp(base, grants.grants, io, version)
  }
  let client: LocalClient
  try {
    client = await open(base)
  } catch (error) {
    io.stderr.write(`smithers-ci: ${(error as Error).message.split("\n")[0]}\n`)
    return 4
  }
  const show = (value: unknown, human: string): void => {
    io.stdout.write(json ? `${JSON.stringify(value)}\n` : `${human}\n`)
  }
  try {
    return await dispatch(client, verb!, rest, parsed, show, io)
  } catch (error) {
    if (error instanceof Usage) {
      io.stderr.write(`smithers-ci: ${error.message}\n`)
      return 2
    }
    if (error instanceof FactoryError) {
      if (json) io.stdout.write(`${JSON.stringify(error.body)}\n`)
      else io.stderr.write(`smithers-ci: ${error.body.message} ${error.body.remedy}\n`)
      return EXIT[error.body.code]
    }
    throw error
  } finally {
    await client.close()
  }
}

const serveMcp = async (
  base: Parameters<typeof open>[0],
  grants: ReadonlyArray<Scope>,
  io: Io,
  version: string
): Promise<number> => {
  const client = await open({ ...base, scopes: grants, principal: "mcp" })
  const methods = client as unknown as Readonly<Record<Method, (input: unknown) => Promise<unknown>>>
  try {
    await serveStdio({
      input: io.stdin,
      output: io.stdout,
      grants,
      version,
      call: async (name, input) => {
        try {
          return { ok: true, value: await methods[name](input) }
        } catch (error) {
          if (error instanceof FactoryError) return { ok: false, error: error.body }
          throw error
        }
      }
    })
    return 0
  } finally {
    await client.close()
  }
}

const checkoutHead = async (client: LocalClient): Promise<string> => {
  const head = await Effect.runPromise(
    Effect.orElseSucceed(git(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { cwd: client.checkout }), () => "")
  )
  if (head === "") throw new Usage("The checkout has no commits.")
  return head
}

const dispatch = async (
  client: LocalClient,
  verb: string,
  rest: ReadonlyArray<string>,
  parsed: Parsed,
  show: (value: unknown, human: string) => void,
  io: Io
): Promise<number> => {
  const key = text(parsed, "--key") ?? randomUUID()
  const rev = async (): Promise<number> => {
    const given = integer(parsed, "--rev")
    if (given !== undefined) return given
    try {
      return (await client.settings({})).rev
    } catch (error) {
      if (error instanceof FactoryError && error.body.code === "missing") return 0
      throw error
    }
  }
  const resolve = async (name: string | undefined): Promise<string> => {
    if (name === undefined || name === "HEAD") {
      const head = (await client.status({})).unsafeHead
      if (head !== null) return head
    }
    if (name !== undefined && /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(name)) return name
    const found = await Effect.runPromise(
      Effect.orElseSucceed(
        git(["rev-parse", "--verify", "-q", `${name ?? "HEAD"}^{commit}`], { cwd: client.checkout }),
        () => ""
      )
    )
    if (found === "") throw new Usage(`Unknown revision ${name}.`)
    return found
  }
  const finish = async (verb: string, started: Operation): Promise<number> => {
    await client.drain()
    const operation = await client.operation({ id: started.id })
    show(operation, operationText(verb, operation))
    return operationExit(operation)
  }
  switch (verb) {
    case "attach": {
      const history = text(parsed, "--history")
      if (history !== undefined && history !== "all" && !/^\d+$/.test(history)) {
        throw new Usage("--history is all or a number of commits.")
      }
      const operation = await client.attach({
        key,
        rev: await rev(),
        ...(history === undefined ? {} : { history: history === "all" ? "all" : Number(history) })
      })
      return finish("Attached", operation)
    }
    case "status": {
      const status = await client.status({})
      show(status, statusText(status))
      return 0
    }
    case "inspect": {
      const epoch = integer(parsed, "--epoch")
      const revision = await client.inspect({
        oid: await resolve(rest[0]),
        ...(epoch === undefined ? {} : { epoch }),
        ...(text(parsed, "--after") === undefined ? {} : { after: text(parsed, "--after")! }),
        ...(integer(parsed, "--limit") === undefined ? {} : { limit: integer(parsed, "--limit")! })
      })
      show(revision, revisionText(revision))
      return 0
    }
    case "check": {
      // One real speculative attempt at the checkout's HEAD: every check runs, and nothing it finds moves a head.
      const head = await checkoutHead(client)
      const operation = await client.verify({ key, rev: await rev(), oid: head, speculative: true })
      await client.drain()
      const settled = await client.operation({ id: operation.id })
      if (settled.state !== "done" || settled.proof === null || settled.proof.oid !== head) {
        show(settled, operationText("Speculative check", settled))
        return Math.max(operationExit(settled), 1)
      }
      const revision = await client.inspect({ oid: head })
      show(
        { operation: settled, revision },
        `Speculative check · ${short(head)} passed (never a safe proof)\n` +
          `  Decision  ${revision.originalDecision.kind} · ${revision.originalDecision.why}\n` +
          `  Verify    smithers-ci verify ${short(head)} --wait`
      )
      return 0
    }
    case "verify": {
      const cold = parsed.flags.has("--cold")
      // HEAD is the checkout's HEAD, not the last head the line saw: the verification folds it in first.
      const oid = rest[0] === undefined || rest[0] === "HEAD" ? await checkoutHead(client) : await resolve(rest[0])
      const operation = await client.verify({ key, rev: await rev(), oid, ...(cold ? { cold: true } : {}) })
      const exit = await finish(cold ? "Cold verification" : "Verification", operation)
      const settled = await client.operation({ id: operation.id })
      // Success is a proof of exactly this revision, and a cold one when cold was asked.
      const proved = settled.proof !== null && settled.proof.oid === oid && (!cold || settled.proof.cold)
      return exit === 0 && !proved ? 1 : exit
    }
    case "queue": {
      const [action, pr] = rest
      if (action === "add" || action === "withdraw") {
        const source = text(parsed, "--source")
        if (pr === undefined || !/^\d+$/.test(pr) || source === undefined) {
          throw new Usage(`queue ${action} PR --source OID`)
        }
        const input = { key, rev: await rev(), pr: Number(pr), source }
        const operation = action === "add" ? await client.enqueue(input) : await client.withdraw(input)
        return finish(action === "add" ? "Queued" : "Withdrawn", operation)
      }
      const page = await client.queue({
        ...(text(parsed, "--after") === undefined ? {} : { after: text(parsed, "--after")! }),
        ...(integer(parsed, "--limit") === undefined ? {} : { limit: integer(parsed, "--limit")! })
      })
      show(page, queueText(page))
      return 0
    }
    case "repairs": {
      if (rest[0] === "retry") {
        if (rest[1] === undefined) throw new Usage("repairs retry ID")
        return finish("Retry", await client.retryRepair({ key, rev: await rev(), id: rest[1] }))
      }
      if (rest[0] !== undefined) {
        const repair = await client.repair({ id: rest[0] })
        show(repair, repairText(repair))
        return 0
      }
      const page = await client.repairs({
        ...(text(parsed, "--after") === undefined ? {} : { after: text(parsed, "--after")! }),
        ...(integer(parsed, "--limit") === undefined ? {} : { limit: integer(parsed, "--limit")! })
      })
      show(page, page.items.length === 0 ? "No repairs." : page.items.map(repairText).join("\n"))
      return 0
    }
    case "cache": {
      const [what, id] = rest
      if (what === "signals") {
        const source = text(parsed, "--source")
        const severity = text(parsed, "--severity")
        if (source !== undefined && source !== "classifier" && source !== "strict_bazel") {
          throw new Usage("--source is classifier or strict_bazel.")
        }
        if (severity !== undefined && severity !== "catastrophic" && severity !== "non_catastrophic") {
          throw new Usage("--severity is catastrophic or non_catastrophic.")
        }
        const page = await client.cacheSignals({
          ...(source === undefined ? {} : { source }),
          ...(severity === undefined ? {} : { severity })
        })
        show(page, page.items.length === 0 ? "No cache signals." : page.items.map(signalText).join("\n"))
        return 0
      }
      if (what === "silences") {
        const page = await client.cacheSilences({ activeOnly: !parsed.flags.has("--all") })
        show(
          page,
          page.items.length === 0
            ? "No model-driven silences."
            : `Active model-driven silences (mutes duplicate agent investigation only; catastrophic events bypass):\n${
              page.items.map(silenceText).join("\n")
            }`
        )
        return 0
      }
      if (what === "unsilence") {
        const reason = text(parsed, "--reason")
        if (id === undefined || reason === undefined) throw new Usage("cache unsilence SILENCE_ID --reason TEXT")
        return finish("Unsilenced", await client.unsilenceCache({ key, rev: await rev(), silenceId: id, reason }))
      }
      throw new Usage("cache signals | cache silences [--all] | cache unsilence SILENCE_ID --reason TEXT")
    }
    case "sync":
      return finish("Synced", await client.sync({ key, rev: await rev() }))
    case "watch": {
      let after = integer(parsed, "--after") ?? (await client.status({})).seq
      if (parsed.flags.has("--once")) {
        const page = await client.events({ after })
        show(page, page.items.length === 0 ? "No new events." : page.items.map(eventText).join("\n"))
        return 0
      }
      for await (const event of client.watch({ after })) {
        show(event, eventText(event))
        after = event.seq
      }
      return 0
    }
    case "op": {
      const byKey = text(parsed, "--key")
      if (rest[0] === undefined && byKey === undefined) throw new Usage("op ID | op --key IDEMPOTENCY_KEY")
      const operation = await client.operation(rest[0] !== undefined ? { id: rest[0] } : { key: byKey! })
      show(operation, operationText("Operation", operation))
      // A query about another process's operation: still working is not an error.
      return operation.state === "accepted" || operation.state === "running" ? 0 : operationExit(operation)
    }
    case "settings": {
      if (rest[0] === "set") {
        const patch: Record<string, unknown> = {}
        for (const [flag, field, read] of SETTINGS_FLAGS) {
          const value = text(parsed, flag)
          if (value !== undefined) patch[field] = read(value)
        }
        if (Object.keys(patch).length === 0) throw new Usage("settings set needs at least one setting.")
        return finish("Saved", await client.configure({ key, rev: await rev(), patch }))
      }
      const settings = await client.settings({})
      show(settings, settingsText(settings))
      return 0
    }
    case "hint": {
      if (parsed.flags.has("--clear")) {
        return finish("Hint cleared", await client.hint({ key, rev: await rev(), text: null }))
      }
      if (!parsed.flags.has("--stdin")) throw new Usage("hint --stdin | hint --clear")
      const hint = (await readAll(io.stdin)).trim()
      return finish("Hint saved", await client.hint({ key, rev: await rev(), text: hint }))
    }
    case "detach": {
      const operation = await client.detach({ key, rev: await rev() })
      await client.drain()
      const settled = await client.operation({ id: operation.id })
      show(settled, `Detached (${settled.id} · ${settled.state}) · private receipts kept · 0 checkout files modified`)
      return operationExit(settled)
    }
    default:
      throw new Usage(`Unknown command ${verb}.`)
  }
}
