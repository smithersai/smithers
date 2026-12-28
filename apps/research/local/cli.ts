import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import type { Snapshot } from "../src/store.ts"
import { shortfall, site, standingOf, steps, tally } from "../src/view.ts"
import { question as demoQuestion, scripted } from "./demo.ts"
import { bundle, type Campaign, start } from "./host.ts"
import { outbound } from "./outbound.ts"

const usage = `Keep a research question open, and see which source changed the answer.

  pnpm research demo                 three passes over invented pages. No key, no network.
  pnpm research ask "<question>"     start a question and run its first pass
  pnpm research check [name]         reread the sources and search again. Without a name, every question.
  pnpm research list                 the questions kept here

Options for ask
  --model claude|openai   who does the research. claude uses the Claude Code login on this machine.
                          openai uses OPENAI_API_KEY. Default: openai when the key is set, otherwise claude.
  --searches <5-100>      searches in each pass. Default 5.
  --planner <model>       Claude model that plans and writes the answer. Default opus.
  --researcher <model>    Claude model that searches. Default haiku.

Options for every command
  --dir <path>            where questions are kept. Default .research in the current directory.
  --json                  print the campaign as JSON. check and list print an array.
`

interface Saved extends Campaign {
  readonly model: "claude" | "openai"
  readonly planner: string
  readonly researcher: string
}

class Refusal extends Error {}

const slug = (question: string) =>
  question.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/gu, "-").slice(0, 48).replace(/^-+|-+$/gu, "")

const where = (path: string) => relative(process.env["INIT_CWD"] ?? process.cwd(), path) || "."

/**
 * A campaign has one writer. The operating system drops a SQLite lock with the process that held it, so a crash cannot
 * hold a question.
 */
const locked = async <A>(directory: string, run: () => Promise<A>): Promise<A> => {
  const lock = new DatabaseSync(join(directory, "lock"), { timeout: 0 })
  try {
    try {
      lock.exec("BEGIN EXCLUSIVE")
    } catch {
      throw new Refusal("Another pass is running for this question.")
    }
    return await run()
  } finally {
    lock.close()
  }
}

/** Makes sure the model can be reached at all, and returns the provider key when the question needs one. */
const keyFor = (model: Saved["model"], kept?: string) => {
  if (model === "claude") {
    if (!spawnSync("claude", ["--version"], { stdio: "ignore" }).error) return undefined
    throw new Refusal("Claude Code is not installed, or claude is not on PATH. Install it and log in, or set OPENAI_API_KEY and ask with --model openai.")
  }
  const key = process.env["OPENAI_API_KEY"]
  if (!key) {
    throw new Refusal(kept
      ? `Set OPENAI_API_KEY. This question was started with it. To use Claude instead, delete ${kept} and ask again with --model claude.`
      : "Set OPENAI_API_KEY, or ask with --model claude.")
  }
  return key
}

const progress = (say: (line: string) => void) => {
  let last = ""
  return (report: Snapshot) => {
    const round = report.rounds[0]
    const line = !report.active || !round
      ? ""
      : round.stage === "planning"
      ? "Planning the searches"
      : round.stage === "researching"
      ? `Searched ${round.received} of ${round.planned}`
      : round.stage === "synthesizing"
      ? "Reviewing the evidence"
      : round.stage === "complete"
      ? "Weighing the answer"
      : ""
    if (line && line !== last) say(line)
    last = line || last
  }
}

const indent = (text: string) => `  ${text.replace(/\s+/gu, " ")}`

const summary = (report: Snapshot) => {
  const lines: string[] = []
  const latest = steps(report)[0]
  if (latest?.kind === "change") {
    lines.push(latest.change.entry.outcome === "first" ? "First answer" : "ANSWER CHANGED", indent(latest.change.entry.text))
    if (latest.change.entry.outcome === "changed") {
      lines.push("", "Because", indent(latest.change.entry.reason))
      for (const { arrived, source } of latest.change.causes) {
        lines.push(indent(`${arrived ? "+" : "-"} [${source.id}] ${site(source.url)}: "${source.quote ?? source.claim}"`))
      }
    }
  } else if (report.answer) lines.push("No change", indent(report.answer.text), "", indent(report.answers[0]?.reason ?? ""))
  else lines.push("No supported answer yet", indent(report.answers[0]?.reason ?? "The pass found nothing that could be checked."))
  const lost = new Set(report.answer?.lost)
  for (const source of report.sources) {
    if (lost.has(source.id)) lines.push("", `Check [${source.id}]: ${standingOf(source, true).text}`)
  }
  lines.push("", tally(report))
  return lines.join("\n")
}

const main = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      model: { type: "string" },
      searches: { type: "string" },
      planner: { type: "string" },
      researcher: { type: "string" },
      dir: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  })
  const [command, ...rest] = positionals
  if (values.help || !command) {
    console.log(usage)
    return
  }
  const root = resolve(process.env["INIT_CWD"] ?? process.cwd(), values.dir ?? ".research")
  const say = (line: string) => values.json || console.log(line)
  // Every command we print must work as printed, from where the user is and with the directory they chose.
  const here = process.env["INIT_CWD"] ?? process.cwd()
  const app = fileURLToPath(new URL("..", import.meta.url))
  const inside = !relative(app, here).startsWith("..")
  const next = (text: string) =>
    `pnpm ${inside ? "" : `-C ${relative(here, app)} `}research ${text}${values.dir === undefined ? "" : ` --dir '${values.dir.replaceAll("'", "'\\''")}'`}`
  const names = () =>
    existsSync(root) ? readdirSync(root).filter((name) => existsSync(join(root, name, "campaign.json"))).sort() : []
  const load = (name: string) => {
    const path = join(root, name, "campaign.json")
    try {
      return JSON.parse(readFileSync(path, "utf8")) as Saved
    } catch {
      throw new Refusal(`${where(path)} is not readable. Restore it, or delete the directory to drop the question.`)
    }
  }

  const publish = async (directory: string, host: Awaited<ReturnType<typeof start>>, report: Snapshot) => {
    writeFileSync(join(directory, "answer.html"), await host.render("html"))
    writeFileSync(join(directory, "answer.md"), await host.render("md"))
    reports.push(report)
  }
  const reports: Snapshot[] = []
  const print = (value: unknown) => values.json && console.log(JSON.stringify(value, null, 2))

  /** One pass. Returns false when the pass did not finish, so that a scheduler sees the failure. */
  const pass = (name: string, saved: Saved, worker: string) => {
    const directory = join(root, name)
    const apiKey = keyFor(saved.model, where(directory))
    return locked(directory, async () => {
      // One pass of engine detail is enough to diagnose the last failure.
      rmSync(join(directory, "engine.log"), { force: true })
      const problems = new Set<string>()
      const host = await start({
        ...saved,
        worker,
        ...(apiKey ? { apiKey } : {}),
        directory: join(directory, "state"),
        log: (line) => appendFileSync(join(directory, "engine.log"), `${line}\n`),
        outbound: outbound(saved.model === "openai" ? "openai" : { claude: saved }, (message) => problems.add(message))
      })
      try {
        const { answer, report } = await host.pass(Date.now(), progress((line) => say(`  ${line}`)))
        await publish(directory, host, report)
        for (const problem of problems) console.error(`  ${problem}`)
        if (!answer || answer.outcome === "unweighed") {
          console.error(`${shortfall(report) ?? "The pass did not finish"}. Evidence already found is kept. Run: ${next(`check ${name}`)}`)
          console.error(`  Details: ${where(join(directory, "engine.log"))}`)
          return false
        }
        say(`\n${summary(report)}\n`)
        say(`Page      ${where(join(directory, "answer.html"))}`)
        say(`Markdown  ${where(join(directory, "answer.md"))}`)
        say(`Next      ${next(`check ${name}`)}`)
        return true
      } finally {
        await host.dispose()
      }
    })
  }

  for (const name of ["model", "searches", "planner", "researcher"] as const) {
    if (command !== "ask" && values[name] !== undefined) {
      throw new Refusal(`--${name} belongs to ask. A question keeps the settings it was started with.`)
    }
  }

  if (command === "ask") {
    const question = rest.join(" ").trim().replace(/\s+/gu, " ")
    if (!question) throw new Refusal("Write the question after ask, in quotes.")
    if (question.length > 300) throw new Refusal(`The question is ${question.length} characters. The limit is 300.`)
    const searches = Number(values.searches ?? 5)
    if (!Number.isInteger(searches) || searches < 5 || searches > 100) throw new Refusal("--searches takes a whole number from 5 to 100.")
    const model = values.model ?? (process.env["OPENAI_API_KEY"] ? "openai" : "claude")
    if (model !== "claude" && model !== "openai") throw new Refusal("--model takes claude or openai.")
    // Two questions can share their first words, or have no Latin letters at all.
    const unique = [slug(question) || "question", createHash("sha256").update(question).digest("hex").slice(0, 8)].join("-")
    const kept = names()
    const open = [slug(question), unique].find((name) => kept.includes(name) && load(name).question === question)
    if (open) throw new Refusal(`This question is already open. Run: ${next(`check ${open}`)}`)
    // The demo writes to its own directory, which must never be a real question's.
    const name = slug(question) && ![...kept, "demo"].includes(slug(question)) ? slug(question) : unique
    const directory = join(root, name)
    const saved: Saved = {
      question,
      researchers: searches,
      // A person who runs check wants the web searched, even when the last pass thought the question was settled.
      revisitDays: 0,
      model,
      planner: values.planner ?? "opus",
      researcher: values.researcher ?? "haiku"
    }
    // Nothing is saved until the pass can start. A refused ask must not leave a question behind.
    keyFor(model)
    const worker = await bundle()
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, "campaign.json"), `${JSON.stringify(saved, null, 2)}\n`)
    say(question)
    if (!await pass(name, saved, worker)) process.exitCode = 1
    print(reports[0])
    return
  }

  if (command === "check") {
    const chosen = rest.length ? rest : names()
    if (!chosen.length) throw new Refusal(`No questions in ${where(root)}. Start one with: ${next('ask "<question>"')}`)
    for (const name of chosen) {
      if (!names().includes(name)) throw new Refusal(`No question named ${name}. Run: ${next("list")}`)
    }
    const worker = await bundle()
    for (const name of chosen) {
      // One question that cannot run must not keep the others from running.
      try {
        const saved = load(name)
        say(saved.question)
        if (!await pass(name, saved, worker)) process.exitCode = 1
      } catch (error) {
        console.error(`  ${name}: ${error instanceof Refusal ? error.message : error instanceof Error ? error.stack : error}`)
        process.exitCode = 1
      }
      say("")
    }
    print(reports)
    return
  }

  if (command === "list") {
    const all = names()
    if (!all.length) say(`No questions in ${where(root)}. Start one with: ${next('ask "<question>"')}`)
    const listed = all.map((name) => {
      try {
        return { name, ...load(name) }
      } catch (error) {
        return { name, problem: (error as Error).message }
      }
    })
    for (const row of listed) say(`${row.name}\n${indent("problem" in row ? row.problem : row.question)}`)
    print(listed)
    return
  }

  if (command === "demo") {
    let turn = 0
    const directory = join(root, "demo")
    const host = await start({
      question: demoQuestion,
      researchers: 5,
      revisitDays: 0,
      worker: await bundle(),
      outbound: scripted(() => turn)
    })
    try {
      say(`${demoQuestion}\nAcme Queue and its pages are invented. The engine is the one that runs your questions.`)
      let last: Snapshot | undefined
      for (turn = 1; turn <= 3; turn++) {
        const { answer, report } = await host.pass(turn * 1000)
        if (!answer) throw new Error(`Demo pass ${turn} did not finish: ${report.rounds[0]?.stage}`)
        say(`\nPass ${turn}\n${summary(report)}`)
        last = report
      }
      mkdirSync(directory, { recursive: true })
      await publish(directory, host, last!)
      print(last)
      say(`\nPage  ${where(join(directory, "answer.html"))}`)
      say(`Next  ${next('ask "<your question>"')}`)
    } finally {
      await host.dispose()
    }
    return
  }

  throw new Refusal(`There is no ${command} command.\n\n${usage}`)
}

try {
  await main()
} catch (error) {
  const expected = error instanceof Refusal || (error as NodeJS.ErrnoException).code?.startsWith("ERR_PARSE_ARGS")
  console.error(expected ? (error as Error).message : error)
  process.exitCode = expected ? 2 : 1
}
