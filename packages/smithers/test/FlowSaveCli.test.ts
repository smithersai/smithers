/**
 * Save, test and rerun through the real CLI, one process per command, over one
 * real completed agent run. The model transport is scripted and offline, so
 * this proves what each run was handed, never the quality of an answer.
 */
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { expect, it } from "vitest"
import { temporaryEnvironment } from "./temporaryEnvironment.ts"

const run = promisify(execFile)
const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url))
const preload = fileURLToPath(new URL("./fixtures/init-native-host.ts", import.meta.url))
const first = "Three tests passed"
const second = "Two tests failed"
const answer = "Checked the generated starter."

it("saves a completed agent run as a flow that new processes discover, check and rerun", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "smithers-flow-save-cli-")))
  const flows = join(root, ".smithers", "flows")
  const saved = join(flows, "test-summary")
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
    expect(result.code, result.output).toBe(1)
    expect(result.output).toContain(code)
    return result.output
  }
  const start = (flow: string, args: string) =>
    succeeds("flow", "start", flow, "--data", JSON.stringify({ args }), "--wait")
  const history = (runId: string) => succeeds("runs", "logs", runId, "--limit", "1000")

  try {
    await mkdir(join(flows, "summarize"), { recursive: true })
    await writeFile(
      join(flows, "summarize", "flow.mdx"),
      "---\ndescription: Summarize a test result.\nmodel: openai:gpt-4o-mini\ncapabilities: []\n---\n\n" +
        "Summarize the arguments in one sentence.\n"
    )

    // An ordinary completed run offers a save and writes none.
    const original = await start("summarize", first)
    expect(original.status).toBe("completed")
    const shown = await succeeds("runs", "show", original.runId)
    const commands = shown.cta.commands as ReadonlyArray<{ command: string }>
    const suggested = commands.find(({ command }) => command.startsWith("smthrs flow save "))?.command
    expect(suggested).toBe(`smthrs flow save ${original.runId} --name summarize-saved`)
    const proposalArgs = suggested!.slice("smthrs ".length).split(" ")
    expect(await readdir(flows)).toEqual(["summarize"])
    const evidence = await history(original.runId)
    expect(JSON.stringify(evidence)).toContain(answer)

    // Followed as printed, the suggestion proposes; the command that prints accepts exactly that.
    const offered = await succeeds(...proposalArgs)
    expect(offered).toMatchObject({ status: "proposed", flow: "summarize-saved", vary: first })
    expect(await readdir(flows)).toEqual(["summarize"])
    const accepting: string = offered.cta.commands[0].command.replace(/^smthrs /, "")
    expect(accepting).toBe(`${proposalArgs.join(" ")} --digest ${offered.digest}`)
    expect(await succeeds(...accepting.split(" "))).toMatchObject({ status: "saved", digest: offered.digest })
    for (const file of offered.files) expect(await readFile(join(root, file.path), "utf8")).toBe(file.contents)
    // The name is taken now, so the same suggestion would be refused and is not made.
    const again = await invoke(["runs", "show", original.runId, "--audience", "human", "--ui", "plain"])
    expect(again.code, again.output).toBe(0)
    expect(again.output).not.toContain("flow save")
    await rm(join(flows, "summarize-saved"), { recursive: true })

    // Nothing is written before a person names the digest of these exact bytes.
    const save = ["flow", "save", original.runId, "--name", "test-summary", "--vary", first]
    await refuses("vary_not_found", [...save.slice(0, 6), "Four tests skipped"])
    await refuses("run_not_found", ["flow", "save", "no-such-run", ...save.slice(3)])
    const proposal = await succeeds(...save)
    expect(proposal).toMatchObject({ status: "proposed", flow: "test-summary", source: "summarize", capabilities: [] })
    await refuses("digest_mismatch", [...save, "--digest", "0".repeat(64)])
    await refuses("person_only", [...save, "--digest", proposal.digest], { SMITHERS_DELEGATE_ACT: "agent" })
    const remote = await invoke([...save, "--remote", "http://127.0.0.1:9", "--json"])
    expect(remote.code, remote.output).not.toBe(0)
    expect(remote.output).toContain("not --remote")
    expect(await readdir(flows)).toEqual(["summarize"])

    // Accepting writes the reviewed files, and none of the run's own output.
    expect(await succeeds(...save, "--digest", proposal.digest)).toMatchObject({
      status: "saved",
      directory: ".smithers/flows/test-summary"
    })
    for (const file of proposal.files) {
      const contents = await readFile(join(root, file.path), "utf8")
      expect(contents).toBe(file.contents)
      for (const absent of [answer, root, original.runId, original.planId ?? answer]) {
        expect(contents).not.toContain(absent)
      }
    }
    await refuses("flow_exists", [...save, "--digest", proposal.digest])

    // A new process discovers the flow and checks both inputs offline.
    expect(await succeeds("flow", "test", "test-summary")).toMatchObject({
      passed: true,
      cases: [{ args: first }, { args: "another-value" }],
      notTested: "A model's answer. No model was called."
    })

    // A rerun is a new run, planned and approved for its own input.
    const rerun = await start("test-summary", second)
    expect(rerun.status).toBe("completed")
    expect(rerun.runId).not.toBe(original.runId)
    const events = await history(rerun.runId) as ReadonlyArray<{ kind: string; payload: { arguments?: string } }>
    expect(events.find((event) => event.kind === "control.agent.prompt-rendered")?.payload.arguments)
      .toBe(`## args\n\n${second}`)
    expect(JSON.stringify(events)).not.toContain(first)
    const { items } = await succeeds("runs", "list") as { items: ReadonlyArray<{ runId: string; planId?: string }> }
    const planOf = (runId: string) => items.find((item) => item.runId === runId)?.planId
    expect(planOf(rerun.runId)).toEqual(expect.any(String))
    expect(planOf(rerun.runId)).not.toBe(planOf(original.runId))
    expect(await history(original.runId)).toEqual(evidence)

    // The check can fail, and removing the directory undoes the save.
    const contract = join(saved, "fixtures", "contract.json")
    await writeFile(contract, (await readFile(contract, "utf8")).replace("Summarize the", "Translate the"))
    await refuses("flow_contract_failed", ["flow", "test", "test-summary"])
    await rm(saved, { recursive: true })
    await refuses("flow_not_found", ["flow", "test", "test-summary"])
    expect(existsSync(join(flows, "summarize", "flow.mdx"))).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)
