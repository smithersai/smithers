/**
 * Draft, test and rerun a flow from a terminal conversation through the real
 * CLI, one process per command. The model transport is scripted and offline,
 * so this proves what each run was handed, never the quality of an answer.
 */
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { expect, it } from "vitest"
import { invoke as invokeTerminal } from "./support/unified-cli.ts"
import { temporaryEnvironment } from "./temporaryEnvironment.ts"

const run = promisify(execFile)
const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url))
const preload = fileURLToPath(new URL("./fixtures/init-native-host.ts", import.meta.url))

/** A project folder and the real CLI in it, one process per command. */
const project = async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "smithers-flow-draft-cli-")))
  const file = join(root, "conversation.jsonl")
  const invoke = async (args: ReadonlyArray<string>, environment: Readonly<Record<string, string>> = {}) => {
    try {
      const settled = await run(process.execPath, ["--no-warnings", "--import", preload, bin, ...args], {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          ...temporaryEnvironment(),
          HOME: root,
          XDG_CONFIG_HOME: join(root, "config"),
          XDG_DATA_HOME: join(root, "data"),
          SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: process.env.SMITHERS_WORKSPACE_JJ_EXPORT_BINARY,
          OPENAI_API_KEY: "fixture-never-sent",
          SMITHERS_BACKEND: "sqlite",
          ...environment
        },
        timeout: 60_000
      })
      return { code: 0, stdout: settled.stdout, output: settled.stdout + settled.stderr }
    } catch (error) {
      const { code, stderr, stdout } = error as { code: number; stdout: string; stderr: string }
      return { code, stdout, output: stdout + stderr }
    }
  }
  const succeeds = async (...args: ReadonlyArray<string>) => {
    const result = await invoke([...args, "--json"])
    expect(result.code, result.output).toBe(0)
    return JSON.parse(result.stdout)
  }
  const refuses = async (code: string, args: ReadonlyArray<string>, environment?: Readonly<Record<string, string>>) => {
    const result = await invoke([...args, "--json"], environment)
    expect(result.code, result.output).not.toBe(0)
    expect(result.output).toContain(code)
  }
  return { root, file, invoke, succeeds, refuses }
}

// What the person typed is data: a shell would run this one.
const first = "Summarize $(touch ran) src/cart.ts"
const second = "Then list what to test in src/cart.ts"
// The only provider configured here is OpenAI, so the person names a model it serves.
const model = "openai:gpt-4o-mini"

/** Saves the conversation both drafts below start from. */
const converse = async (root: string, file: string) => {
  const records = [
    { type: "session", version: 1, id: "conversation-1", cwd: root, createdAt: 1 },
    // An older version wrote the first turn, without saying who sent it.
    { type: "user", at: 1, text: first },
    { type: "outcome", at: 2, prompt: first, outcome: { _tag: "done", answer: "PRIVATE ANSWER" } },
    { type: "user", at: 3, text: "Delete it", by: "user" },
    { type: "outcome", at: 4, prompt: "Delete it", outcome: { _tag: "failed", message: "PRIVATE FAILURE" } },
    { type: "user", at: 5, text: second, by: "user" },
    { type: "outcome", at: 6, prompt: second, outcome: { _tag: "done", answer: "PRIVATE ANSWER" } },
    { type: "user", at: 7, text: "PRIVATE BUTTON src/cart.ts", by: "action" },
    {
      type: "outcome",
      at: 8,
      prompt: "PRIVATE BUTTON src/cart.ts",
      outcome: { _tag: "done", answer: "PRIVATE ANSWER" }
    },
    { type: "user", at: 9, text: "Read /tmp/PRIVATE", by: "user" },
    { type: "outcome", at: 10, prompt: "Read /tmp/PRIVATE", outcome: { _tag: "done", answer: "PRIVATE ANSWER" } }
  ]
  await writeFile(file, records.map((record) => `${JSON.stringify(record)}\n`).join(""))
}

it("drafts a flow from a conversation that new processes discover, check and run on new input", async () => {
  const { file, invoke, refuses, root, succeeds } = await project()
  try {
    await converse(root, file)

    const listed = await succeeds("flow", "draft", file)
    expect(listed).toMatchObject({
      status: "listed",
      instructions: [{ number: 1, text: first, unverified: true }, { number: 3, text: second }],
      excluded: [
        { number: 2, reason: "not_finished" },
        { number: 4, reason: "not_typed" },
        { number: 5, reason: "private" }
      ]
    })
    expect(listed.instructions[1]).not.toHaveProperty("unverified")
    expect(JSON.stringify(listed)).not.toContain("PRIVATE")

    const draft = ["flow", "draft", file, "--name", "cart", "--instructions", "1,3", "--vary", "src/cart.ts"]
    await refuses("--access", draft)
    const unnamed = [...draft, "--example", "src/price.ts", "--access", "read"]
    const complete = [...unnamed, "--model", model]
    await Promise.all(
      ["1,2", "1,4", "1,5"].map((refused) =>
        refuses("instruction_not_offered", complete.map((each) => each === "1,3" ? refused : each))
      )
    )
    await refuses("model_not_portable", [...unnamed, "--model", `${model}@codex-work`])
    const proposal = await succeeds(...complete)
    expect(proposal).toMatchObject({ status: "proposed", flow: "cart", model, capabilities: ["fs:read:**"] })
    // Without --model the draft names none, and neither review approves the other's files.
    const modelless = await succeeds(...unnamed)
    expect(modelless).not.toHaveProperty("model")
    expect(JSON.stringify(modelless.files)).not.toContain("model:")
    await refuses("digest_mismatch", [...complete, "--digest", modelless.digest])
    await refuses("digest_mismatch", [...unnamed, "--model", "openai:gpt-6-luna", "--digest", proposal.digest])
    // The person repeats the command they typed; none is printed with the conversation's words in it.
    expect(JSON.stringify(proposal.cta ?? {})).not.toContain("touch")
    // Redirected output is always structured. Exercise the human review on a terminal.
    let review = ""
    const terminal = await invokeTerminal([...complete, "--root", root, "--audience", "human", "--ui", "plain"], {
      stdout: {
        isTTY: true,
        columns: 100,
        write: (text) => {
          review += text
        }
      }
    })
    expect(terminal.codes, terminal.stderr).toEqual([])
    const shown = review + terminal.stdout
    expect(shown).toContain(`--digest ${proposal.digest}`)
    expect(shown).toContain(`model: "${model}"`)
    for (const each of proposal.files) expect(shown).toContain(each.contents.trimEnd())
    await refuses("digest_mismatch", [...complete, "--digest", "0".repeat(64)])
    await refuses("person_only", [...complete, "--digest", proposal.digest], { SMITHERS_DELEGATE_ACT: "agent" })
    await refuses("not --remote", [...complete, "--remote", "http://127.0.0.1:9"])
    expect(existsSync(join(root, ".smithers", "flows"))).toBe(false)

    const saved = await succeeds(...complete, "--digest", proposal.digest)
    expect(saved).toMatchObject({ status: "saved", directory: ".smithers/flows/cart", digest: proposal.digest })
    expect(saved.cta.commands.map(({ command }: { command: string }) => command)).toEqual([
      "smthrs flow test cart",
      "smthrs flow start cart --data '{\"args\":\"new input\"}' --wait"
    ])
    for (const each of proposal.files) {
      const contents = await readFile(join(root, each.path), "utf8")
      expect(contents).toBe(each.contents)
      expect(contents).not.toContain("PRIVATE")
      expect(contents).not.toContain(root)
    }
    await refuses("flow_exists", [...complete, "--digest", proposal.digest])

    expect(await succeeds("flow", "test", "cart")).toMatchObject({
      passed: true,
      cases: [{ args: "src/cart.ts" }, { args: "src/price.ts" }],
      notTested: "A model's answer. No model was called."
    })

    // Nothing edits the saved files between the save and either run.
    const start = (args: string) => succeeds("flow", "start", "cart", "--data", JSON.stringify({ args }), "--wait")
    const [one, two] = [await start("src/tax.ts"), await start("src/ship.ts")]
    expect([one.status, two.status]).toEqual(["completed", "completed"])
    const { items } = await succeeds("runs", "list") as { items: ReadonlyArray<{ runId: string; planId?: string }> }
    const plans = [one, two].map(({ runId }) => items.find((item) => item.runId === runId)?.planId)
    expect(plans).toEqual([expect.any(String), expect.any(String)])
    expect(new Set(plans).size).toBe(2)
    for (const [{ runId }, args] of [[one, "src/tax.ts"], [two, "src/ship.ts"]] as const) {
      const events = await succeeds("runs", "logs", runId, "--limit", "1000") as ReadonlyArray<
        { kind: string; payload: { arguments?: string; seat?: string } }
      >
      expect(events.find((event) => event.kind === "control.agent.prompt-rendered")?.payload.arguments)
        .toBe(`## args\n\n${args}`)
      expect(events.find((event) => event.kind === "control.agent.turn-opened")?.payload.seat).toBe(model)
      expect(JSON.stringify(events)).not.toContain("src/cart.ts")
    }
    for (const each of proposal.files) expect(await readFile(join(root, each.path), "utf8")).toBe(each.contents)
    expect(existsSync(join(root, "ran"))).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)

it("gives each changing text its own named input, filled where its old text was", async () => {
  const { file, invoke, refuses, root, succeeds } = await project()
  try {
    await converse(root, file)
    const several = [
      ...["flow", "draft", file, "--name", "report", "--instructions", "1", "--access", "read", "--model", model],
      ...["--vary", "src/cart.ts", "--vary", "Summarize"]
    ]
    await refuses("one --example", [...several, "--example", "src/price.ts"])
    await refuses("one --as", [...several, "--as", "file"])
    const both = [...several, "--example", "src/price.ts", "--example", "Explain", "--as", "file", "--as", "verb"]
    const reviewed = await succeeds(...both)
    expect(reviewed).toMatchObject({
      changed: "Explain $(touch ran) src/price.ts",
      inputs: [{ name: "file", default: "src/cart.ts" }, { name: "verb", default: "Summarize" }]
    })
    const kept = await succeeds(...both, "--digest", reviewed.digest)
    expect(kept.cta.commands.map(({ command }: { command: string }) => command)).toEqual([
      "smthrs flow test report",
      "smthrs flow start report --data '{\"file\":\"new input\",\"verb\":\"new input\"}' --wait"
    ])
    expect(await succeeds("flow", "test", "report")).toMatchObject({
      passed: true,
      cases: [{ name: "original" }, { name: "defaults" }, { name: "changed" }]
    })
    // A name the flow does not take is refused before anything is approved, without repeating the text.
    const before = (await succeeds("runs", "list")).items.length
    const mistaken = await invoke([
      ...["flow", "start", "report", "--data", JSON.stringify({ path: "PRIVATE" }), "--wait", "--json"]
    ])
    expect(mistaken.code, mistaken.output).not.toBe(0)
    expect(mistaken.output).toContain("This flow's inputs are file, verb")
    expect(mistaken.output).not.toContain("PRIVATE")
    expect((await succeeds("runs", "list")).items).toHaveLength(before)
    const filled = await succeeds("flow", "start", "report", "--data", JSON.stringify({ file: "src/tax.ts" }), "--wait")
    expect(filled.status).toBe("completed")
    expect(existsSync(join(root, "ran"))).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)

it("finds what a person repeats, drafts it, checks it and exports it as a skill", async () => {
  const { file, refuses, root, succeeds } = await project()
  try {
    const typed = (display: string, index: number) => ({
      display,
      pastedContents: {},
      timestamp: Date.UTC(2026, 11, 1 + index),
      project: "/elsewhere",
      sessionId: `s${index}`
    })
    const commit = "Do atomic conventional commits"
    await writeFile(
      file,
      [0, 1, 2].flatMap((index) => [typed(commit, index), typed(`PRIVATE once ${index} ${"ab".repeat(index)}`, index)])
        .map((record) => `${JSON.stringify(record)}\n`).join("")
    )
    const listed = await succeeds("flow", "draft", file)
    expect(listed).toMatchObject({
      instructions: [{ number: 1, text: commit, unverified: true, repeat: { uses: 3, conversations: 3, days: 3 } }],
      excluded: []
    })
    expect(JSON.stringify(listed)).not.toContain("PRIVATE")

    await refuses("person_only", ["flow", "draft", file], { SMITHERS_DELEGATE_ACT: "agent" })

    const draft = ["flow", "draft", file, "--name", "commit", "--instructions", "1", "--access", "run"]
    await refuses("one --as", [...draft, "--as", "note"])
    const proposal = await succeeds(...draft)
    const saved = await succeeds(...draft, "--digest", proposal.digest)
    expect(saved.cta.commands.at(-1).command).toBe(
      "smthrs flow start commit --data '{\"note\":\"new input\"}' --wait"
    )
    const tested = await succeeds("flow", "test", "commit")
    expect(tested.cta.commands.at(-1).command).toBe("smthrs flow skill commit --for claude")

    const skill = ["flow", "skill", "commit", "--for", "claude", "--description", "Use for: commit my work"]
    const reviewed = await succeeds(...skill)
    expect(existsSync(join(root, ".claude"))).toBe(false)
    // The digest covers the folder: what was reviewed for this project is not accepted for a home folder.
    const home = join(root, "home")
    await mkdir(home)
    await refuses("digest_mismatch", [...skill, "--global", "--digest", reviewed.digest], { HOME: home })
    expect(existsSync(join(home, ".claude"))).toBe(false)
    await refuses("person_only", [...skill, "--digest", reviewed.digest], { SMITHERS_DELEGATE_ACT: "agent" })
    await refuses("not --remote", [...skill, "--remote", "http://127.0.0.1:9"])
    expect(await succeeds(...skill, "--digest", reviewed.digest)).toMatchObject({
      status: "saved",
      directory: ".claude/skills/commit"
    })
    const contents = await readFile(join(root, ".claude/skills/commit/SKILL.md"), "utf8")
    expect(contents).toBe(reviewed.files[0].contents)
    expect(contents).toContain(`# Task\n\n${commit}\n\n# For this run\n\n[args.note]\n`)
    await refuses("skill_exists", [...skill, "--digest", reviewed.digest])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)
