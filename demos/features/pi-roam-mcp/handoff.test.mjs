// Read a real failed Smithers run from Pi, reconnect, and check what the connection refuses.
// Run: node --test demos/features/pi-roam-mcp/handoff.test.mjs
import { McpClient, McpError, StdioTransport } from "@earendil-works/pi-mcp"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { createProject, environment, fixChangelog, run, smthrs } from "./project.mjs"

const serverArgs = [...smthrs.args, "--mcp"]
const profile = { SMITHERS_MCP_PROFILE: "pi" }
const missingEntry = "CHANGELOG.md has no entry for 1.4.0"

let directory
let project
/** The failed run's ID, as the CLI reports it. */
let failedRun

/** Runs one `smthrs` read and decodes its JSON answer. */
const read = (...args) => {
  const result = run(project, ...args)
  assert.equal(result.status, 0, result.stdout + result.stderr)
  return JSON.parse(result.stdout)
}

/** Opens a new Smithers process with Pi's own client, as a Pi session does, and closes it. */
const withPi = async (use) => {
  const client = new McpClient({
    name: "pi-handoff-demo",
    version: "1.0.0",
    connectTimeoutMs: 300_000,
    requestTimeoutMs: 180_000
  })
  try {
    await client.connect(
      new StdioTransport({
        command: smthrs.command,
        args: serverArgs,
        cwd: project.root,
        env: { ...environment(project), ...profile },
        inheritEnv: false
      })
    )
    return await use(client)
  } finally {
    await client.close()
  }
}

const answer = async (client, name, args = {}) => {
  const result = await client.callTool(name, args)
  assert.notEqual(result.isError, true, `${name}: ${result.content?.[0]?.text}`)
  return JSON.parse(result.content[0].text)
}

/** The server's reason for refusing a call. A timeout or a dropped connection is not a refusal. */
const refusal = async (client, name, args) => {
  try {
    const result = await client.callTool(name, args)
    assert.equal(result.isError, true, `${name} was served: ${result.content?.[0]?.text}`)
    return result.content[0].text
  } catch (error) {
    if (error instanceof McpError) return error.message
    throw error
  }
}

/** The stock Pi CLI, when it is installed beside this demo. */
const piCli = (() => {
  try {
    return fileURLToPath(new URL("bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")))
  } catch {
    return undefined
  }
})()

const pi = (...args) => {
  const result = spawnSync(process.execPath, [piCli, "mcp", ...args], {
    cwd: project.root,
    env: { ...environment(project), PI_OFFLINE: "1" },
    encoding: "utf8",
    timeout: 300_000
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stdout + result.stderr)
  return result.stdout
}

before(() => {
  directory = mkdtempSync(join(tmpdir(), "pi-handoff-"))
  project = createProject(directory)
  const started = run(project, "flow", "start", "release-check", "--wait")
  assert.equal(started.status, 1, `the release check must fail: ${started.stdout}${started.stderr}`)
  const { items } = read("runs", "list")
  assert.equal(items.length, 1)
  failedRun = items[0].runId
})

after(() => {
  if (directory) rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
})

test("stock Pi CLI registers the server, finds two tools and removes it", {
  skip: piCli === undefined && "install @earendil-works/pi-coding-agent@1.12.0 to check discovery"
}, () => {
  pi("add", "smithers", "--env", "SMITHERS_MCP_PROFILE=pi", "--", smthrs.command, ...serverArgs)

  // Pi's 60-second default is short for a cold start from source on a busy machine.
  const file = join(project.home, ".pi/agent/mcp.json")
  const config = JSON.parse(readFileSync(file, "utf8"))
  assert.deepEqual(config.mcpServers.smithers, { command: smthrs.command, args: serverArgs, env: profile })
  config.mcpServers.smithers.timeout = 240
  writeFileSync(file, JSON.stringify(config))

  const { servers, errors } = JSON.parse(pi("list", "--json"))
  assert.deepEqual(errors, [])
  assert.deepEqual(
    servers.map(({ name, state, tools }) => ({ name, state, tools: tools.toSorted() })),
    [{ name: "smithers", state: "connected", tools: ["runs_handoff", "runs_list"] }]
  )

  pi("remove", "smithers")
  assert.deepEqual(JSON.parse(pi("list", "--json")).servers, [])
})

test("two Pi connections read the failed run the CLI shows", async () => {
  const session = () =>
    withPi(async (client) => {
      const tools = await client.listTools()
      assert.deepEqual(tools.map((tool) => tool.name).sort(), ["runs_handoff", "runs_list"])
      assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint === true))
      const { runs } = await answer(client, "runs_list")
      const handoff = await answer(client, "runs_handoff", {
        run: runs[0].runId,
        expectedRevision: project.revision
      })
      return { runs, handoff }
    })
  const first = await session()
  assert.deepEqual(await session(), first, "a reconnect must read the same record")

  const { handoff, runs } = first
  assert.deepEqual(runs.map((entry) => [entry.runId, entry.flowId, entry.status]), [
    [failedRun, "release-check", "failed"]
  ])
  assert.equal(handoff.complete, true)
  assert.deepEqual(handoff.revision, { state: "recorded", value: project.revision, matchesExpected: true })
  assert.deepEqual(handoff.failedCheck, {
    state: "recorded",
    check: "release/Changelog",
    error: "release/CheckFailed",
    message: missingEntry,
    attempts: 1
  })
  assert.equal(handoff.changedFiles.state, "unavailable")
  assert.deepEqual(handoff.nextAction, {
    state: "recorded",
    actor: "person",
    action: "Fix the cause, then start a fresh run.",
    command: "smthrs flow start release-check"
  })
  assert.ok(!JSON.stringify(first).includes(directory), "no machine path leaves the server")

  const shown = read("runs", "show", failedRun)
  assert.equal(shown.runId, handoff.runId)
  assert.equal(shown.status, handoff.status)
  assert.equal(shown.failure.action, handoff.failedCheck.check)
  assert.equal(shown.failure.message, handoff.failedCheck.message)
})

test("Pi cannot start, approve, widen the scope or read an inexact run", async () => {
  await withPi(async (client) => {
    for (
      const [name, args, reason] of [
        ["flow_start", { flow: "release-check" }, /flow_start/],
        ["approvals_approve", {}, /approvals_approve/],
        ["call_write_tool", { name: "flow_start", arguments: { flow: "release-check" } }, /call_write_tool/],
        ["runs_list", { root: directory }, /--root is not accepted over MCP/],
        ["runs_handoff", { run: failedRun, remote: "http://127.0.0.1:1" }, /--remote is not accepted over MCP/],
        ["runs_handoff", { run: `${failedRun}0` }, /Run not found/],
        ["runs_handoff", { run: failedRun, expectedRevision: project.revision.slice(0, 12) }, /expectedRevision/]
      ]
    ) assert.match(await refusal(client, name, args), reason)
  })
  assert.deepEqual(read("runs", "list").items.map((entry) => entry.runId), [failedRun], "no call started a run")
})

test("after a person fixes the check, the old handoff is stale and the new run passes", async () => {
  const revision = fixChangelog(project)
  const started = run(project, "flow", "start", "release-check", "--wait")
  assert.equal(started.status, 0, started.stdout + started.stderr)

  await withPi(async (client) => {
    assert.match(
      await refusal(client, "runs_handoff", { run: failedRun, expectedRevision: revision }),
      /is stale/
    )
    const { runs } = await answer(client, "runs_list")
    assert.equal(runs.length, 2)
    const passed = runs.find((entry) => entry.runId !== failedRun)
    const handoff = await answer(client, "runs_handoff", { run: passed.runId, expectedRevision: revision })
    assert.equal(handoff.status, "completed")
    assert.deepEqual(handoff.revision, { state: "recorded", value: revision, matchesExpected: true })
    assert.equal(handoff.failedCheck.state, "none")
    assert.equal(handoff.nextAction.state, "none")
  })
})
