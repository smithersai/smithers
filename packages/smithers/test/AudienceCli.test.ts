import * as ScriptedJudge from "@smthrs/agent/ScriptedJudge"
import * as Audience from "@smthrs/build-cli/Audience"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { makeCli } from "../src/Cli.ts"

const roots: Array<string> = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})
const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "smthrs-audience-cli-"))
  roots.push(root)
  return root
}
const invoke = async (args: Array<string>, env: Record<string, string>, terminal = true) => {
  const result = { stdout: "", stderr: "", code: 0 }
  const presentation = Audience.fromArguments(args, { env, stdin: terminal, stdout: terminal, stderr: terminal })
  const stdout = {
    isTTY: terminal,
    columns: 80,
    write: (text: string) => {
      result.stdout += text
    }
  }
  const stderr = {
    isTTY: terminal,
    columns: 80,
    write: (text: string) => {
      result.stderr += text
    }
  }
  const exit = (code: number) => {
    if (code !== 0) result.code = code
  }
  await makeCli({ evaluator: ScriptedJudge.layer, environment: env, presentation, stdout, stderr, exit }).serve(
    Audience.incurArguments(args, presentation),
    {
      env,
      exit,
      stdout: stdout.write
    }
  )
  return result
}

describe("audience-aware public CLI", { timeout: 90_000 }, () => {
  it("shows Smithers Agent in root help and explains the coding defaults", async () => {
    const root = await invoke(["--help"], {})
    expect(root.stdout).toMatch(/^\s+code\s+Start Smithers Agent/m)
    const help = await invoke(["code", "--help"], {})
    expect(help.code, help.stdout + help.stderr).toBe(0)
    expect(help.stdout).toContain("Usage: smthrs code [directory]")
    expect(help.stdout).toContain("--approve ask")
    expect(help.stdout).toContain("--approve deny")
    expect(help.stdout).toContain("--record")
    expect(help.stdout).toContain("--print, -p")
    const tui = await invoke(["tui", "-h"], {})
    expect(tui.stdout).toContain("--record")
    expect(tui.stdout).not.toContain("--approve deny")
    const agent = await invoke(["agent", "--help"], {})
    expect(agent.stdout).toContain("Usage: smthrs agent")
    expect(agent.stdout).not.toContain("--record")
  })

  it("ends root help at a terminal with how to start, and leaves agents, pipes and other help alone", async () => {
    const start =
      /\nStart here, in your project:\n {2}smthrs {9}Open the terminal\n[^]*\n {2}smthrs doctor {2}[^\n]+\n$/
    expect((await invoke(["--help"], {})).stdout).toMatch(start)
    expect((await invoke(["-h"], {})).stdout).toMatch(start)
    expect((await invoke(["--help"], {}, false)).stdout).not.toContain("Start here")
    for (
      const [args, env] of [
        [["--help"], { SMITHERS_DELEGATE_ACT: "agent" }],
        [["flow", "--help"], {}],
        [["doctor", "--help"], {}],
        [["--llms"], {}]
      ] as const
    ) {
      expect((await invoke([...args], env)).stdout, args.join(" ")).not.toContain("Start here")
    }
  })

  it("omits deferred groups from discovery while explicit help still resolves", async () => {
    const help = await invoke(["--help"], {})
    const manifest = await invoke(["--llms-full", "--format", "json"], {})
    const commands = JSON.parse(manifest.stdout).commands as Array<{ name: string }>
    for (const group of ["tui", "triggers", "org"]) {
      expect(help.stdout).not.toMatch(new RegExp(`^\\s+${group}\\s`, "m"))
      expect(commands.some((command) => command.name === group || command.name.startsWith(group + " "))).toBe(false)
      const explicit = await invoke([group, "--help"], {})
      expect(explicit.code, explicit.stdout + explicit.stderr).toBe(0)
      expect(explicit.stdout).toContain(group)
    }
    const shortHelp = await invoke(["--audience", "human", "tui", "-h"], {})
    expect(shortHelp.code, shortHelp.stdout + shortHelp.stderr).toBe(0)
    expect(shortHelp.stdout).toContain("Usage: smthrs tui")
    const manifestWithHelp = await invoke(["tui", "--help", "--llms-full", "--format", "json"], {})
    expect(manifestWithHelp.stdout).not.toContain("Usage: smthrs tui")
  })

  it("returns compact Incur data and next actions to a harness with a PTY", async () => {
    const root = await fixture()
    const result = await invoke(["flow", "list", "--root", root], { CLAUDECODE: "1" })
    expect(result.code, result.stderr + result.stdout).toBe(0)
    expect(result.stdout).toContain("cta:")
    expect(result.stdout).toContain("flow plan --help")
    expect(result.stdout).not.toContain("\u001b")
    expect(result.stderr).toBe("")
  })
  it("gives a human a readable result without progress when silent", async () => {
    const root = await fixture()
    const result = await invoke(["flow", "list", "--root", root, "--audience", "human", "--silent"], {
      CLAUDECODE: "1"
    })
    expect(result.code, result.stderr + result.stdout).toBe(0)
    expect(result.stdout).toContain("flow list")
    expect(result.stdout).toContain("No flows discovered under .smithers/flows/.")
    expect(result.stdout).toContain("Next:")
    expect(result.stdout).not.toContain("cta:")
    expect(result.stderr).toBe("")
  })
  it("names .smithers/flows/ once when flows remain in a root flows/, and loads none of them", async () => {
    const root = await fixture()
    await mkdir(join(root, "flows", "review"), { recursive: true })
    await writeFile(join(root, "flows", "review", "flow.mdx"), "---\ndescription: Old review.\n---\nReview.\n")
    const human = await invoke(["flow", "list", "--root", root, "--audience", "human", "--silent"], {
      CLAUDECODE: "1"
    })
    expect(human.code, human.stderr + human.stdout).toBe(0)
    expect(human.stdout).toContain("No flows discovered under .smithers/flows/.")
    expect(human.stdout.split("Flows in flows/ are not loaded; move them to .smithers/flows/.")).toHaveLength(2)
    const json = await invoke(["flow", "list", "--root", root, "--json"], {})
    expect(json.code, json.stderr).toBe(0)
    const page = JSON.parse(json.stdout)
    expect(page.items).toEqual([])
    expect(page.warnings).toEqual([{
      code: "retired_root",
      path: join(root, "flows"),
      message: "Flows in flows/ are not loaded; move them to .smithers/flows/."
    }])
  })
  it("keeps explicit JSON machine-readable for humans and leaves help inert", async () => {
    const root = await fixture()
    const help = await invoke(["runs", "logs", "--help"], {})
    expect(help.stdout).toContain("--limit")
    expect(await readdir(root)).toEqual([])
    const result = await invoke(["flow", "list", "--root", root, "--audience", "human", "--json"], {})
    expect(result.code, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ _tag: "flows", items: [] })
    expect(result.stdout).not.toContain("\u001b")
  })
})
