/**
 * The MCP docs, checked against the servers they describe (#1856).
 *
 * The site reference once told agents to discover `flow_start`, which the
 * executable never serves. Every name here comes from the server, never from
 * a copy in this file.
 */
import { Cli as Incur, Mcp } from "incur"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { makeCli } from "../src/Cli.ts"
import { createPiCli } from "../src/cli/McpProfile.ts"

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8")
const guide = read("../docs/guides/wire-the-mcp-server.md")
// The standalone docs site was retired for M-35. The npm package retains
// its MCP guide; verify the documentation users actually receive.
const piGuide = guide.split("## Read runs without write tools")[1]?.split("\n## ")[0] ?? ""
const reference = guide.split("## Canonical tools and independent approval")[1]?.split("`approvals_approve`")[0] ?? ""

/** Backticked names in one piece of text, in order. */
const names = (text: string) => [...text.matchAll(/`([a-z_-]+)`/g)].map((match) => match[1] ?? "")
const excluded = names(
  guide.replaceAll(/\s+/g, " ").match(/([^.]*) are absent from both discovery and dispatch/)?.[1] ?? ""
)

/** The tool names `smthrs --mcp` serves through its discovery tools. */
const unified = new Set(
  Mcp.collectTools(Incur.toCommands.get(makeCli() as never) ?? new Map(), []).map((tool) => tool.name)
)

describe("the unified MCP docs", () => {
  it("keeps local-only commands out of the canonical install-tool examples", () => {
    expect(reference).not.toMatch(/`(?:flow_list|flow_plan|flow_execute|runs_show|approvals_list)`/)
    expect(reference).toContain("`flows`")
    expect(reference).toContain("`flow_show`")
  })

  it("documents doctor alongside the registration subcommand shown by help", async () => {
    let help = ""
    await makeCli().serve(["mcp", "--help"], {
      stdout: (text) => {
        help += text
      }
    })
    expect(help).toContain("doctor")
    expect(guide).toContain("smthrs mcp doctor")
    expect(guide).not.toContain("only subcommand")
  })

  it("runs the documented doctor against the served MCP tools", async () => {
    let out = "", code: number | undefined
    await makeCli({ exit: (value) => void (code = value) }).serve(["mcp", "doctor", "--format", "json"], {
      stdout: (text) => {
        out += text
      },
      exit: (value) => void (code = value)
    })
    expect(code, out).toBeUndefined()
    const report = JSON.parse(out)
    expect(report).toMatchObject({ ok: true, errors: [] })
    const served = report.tools.map((tool: { name: string }) => tool.name)
    expect(report.toolCount).toBe(served.length)
    expect(served).toContain("flow_show")
    expect(served.filter((name: string) => name.startsWith("memory_")).sort())
      .toEqual(["memory_get", "memory_list", "memory_recall", "memory_set"])
    expect(served.filter((name: string) => excluded.includes(name))).toEqual([])
  })

  it("says the approval-bearing verbs are absent, and they are", () => {
    const sentence = guide.replaceAll(/\s+/g, " ").match(/([^.]*) are absent from both discovery and dispatch/)?.[1]
    const absent = names(sentence ?? "")

    expect(absent.length).toBeGreaterThan(0)
    expect(absent.filter((name) => unified.has(name))).toEqual([])
  })

  it("tells agents to discover only tools the server serves", () => {
    const listed = names(reference).filter((name) => /^(flow|approvals|runs)_/.test(name))

    expect(listed.length).toBeGreaterThan(0)
    expect(listed.filter((name) => !unified.has(name))).toEqual([])
  })

  it("lists precisely the tools served by the read-only Pi profile", () => {
    expect(piGuide).toMatch(/^pi mcp add smithers --env SMITHERS_MCP_PROFILE=pi -- \S+ --mcp$/m)
    const pi = Mcp.collectTools(Incur.toCommands.get(createPiCli()) ?? new Map(), [])
    const table = piGuide.split("\n\n").find((block) => block.startsWith("| Tool |"))
    // Check every row, including unexpected tools without code formatting.
    const rows = table?.trim().split("\n").slice(2).map((row) => row.split("|")[1]?.trim())
    const served = pi.map((tool) => tool.name).sort()
    expect(served).toEqual(["runs_handoff", "runs_list"])
    expect(rows?.sort()).toEqual(served.map((name) => `\`${name}\``))
    expect(names(piGuide).filter((name) => /^(flow|approvals|runs|run)_/.test(name)).sort()).toEqual(served)
  })

  it("never describes an unserved verb as an MCP tool", () => {
    const tools = (text: string) =>
      names(text).filter((name) =>
        /^(flow|approvals|runs|run)_/.test(name) && !excluded.includes(name) && !unified.has(name)
      )

    expect(tools(reference)).toEqual([])
    // Pi serves a separate catalog. A Pi-only name anywhere else still fails.
    expect(tools(guide.replace(piGuide, ""))).toEqual([])
    expect(excluded).toEqual(["approvals_approve", "approvals_deny", "flow_start"])
  })
})
