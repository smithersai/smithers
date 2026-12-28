import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"
import { discover } from "./discovery.mjs"

const privateText = "private-example-123"
const steps = ["inspect", "edit", "test"]
const sessions = () =>
  [400, 240, 300, 180].map((seconds, i) => ({
    id: "session-" + i,
    title: privateText + i,
    agent: "Codex",
    host: "Mini",
    repo: "demo",
    status: "shipped",
    evidence: "All passed",
    steps,
    seconds,
    heldOut: i === 3
  }))

test("separates repositories, fan-outs and held-out traces, including failed cases", () => {
  const runs = sessions()
  const result = discover(runs)
  const [plan] = result.proposals
  assert.deepEqual(plan.steps, steps)
  assert.equal(plan.examples.length, 3)
  assert.equal(plan.check.result, "passed")
  assert.equal(plan.check.saved, 120)
  assert.equal(result.evaluate(plan.examples, ["test", "inspect"]).result, "failed")
  assert.throws(() => result.skill(["test", privateText]))
  assert.throws(() => result.skill(["test", "__proto__"]))
  assert.throws(() => result.evaluate(plan.examples, ["edit"]))
  assert.equal(discover(runs.slice(0, 3)).proposals[0].check.result, "needs case")
  runs[3].seconds = 440
  assert.equal(discover(runs).proposals[0].check.saved, -140)
  runs[3].steps = ["inspect", "test"]
  assert.equal(discover(runs).proposals[0].check.result, "failed")
  assert.equal(discover(runs).proposals[0].check.saved, undefined)
  runs[3].steps = steps
  runs[3].status = "running"
  assert.equal(discover(runs).proposals[0].check.result, "failed")
  runs[2].parent = runs[1].id
  assert.equal(discover(runs).proposals.length, 0)
  delete runs[2].parent
  runs[2].repo = "another"
  assert.equal(discover(runs).proposals.length, 0)
})

test("consecutive identical actions count independently during discovery and replay", () => {
  const repeated = ["inspect", "edit", "test", "test"]
  const runs = sessions()
  runs[0].steps = repeated
  assert.equal(discover(runs).proposals.length, 0)
  runs[1].steps = runs[2].steps = repeated
  const [incomplete] = discover(runs).proposals
  assert.deepEqual(incomplete.steps, repeated)
  assert.equal(incomplete.check.result, "failed")
  assert.equal(incomplete.check.matched, 3)
  runs[3].steps = repeated
  const result = discover(runs)
  assert.equal(result.proposals[0].check.result, "passed")
  assert.equal(result.evaluate(result.proposals[0].examples, [...repeated, "test"]).result, "failed")
})

function adversarialRuns(title) {
  const [sample, , , heldOut] = sessions()
  const runs = Array.from({ length: 900 }, (_, index) => ({
    ...sample,
    id: String(index),
    steps: ["inspect", "edit", ...Array(Math.floor(index / 3) + 1).fill("test")]
  }))
  return [...runs, { ...heldOut, title }]
}

test("rejects oversized shared fields before building hundreds of escaped citations", () => {
  const runs = adversarialRuns('"'.repeat(1024 * 1024))
  assert.throws(() => discover(runs), /fields/)
  runs.at(-1).title = '"'.repeat(256)
  assert.equal(discover(runs).proposals.length, 300)
  for (const field of ["repo", "host", "agent", "id", "parent", "evidence", "decision", "transcript"]) {
    assert.throws(() => discover([{ ...runs[0], [field]: "a".repeat(65537) }]), /fields/)
  }
  assert.throws(() => discover(runs.map((r) => ({ ...r, evidence: "&".repeat(1000) }))), /fewer records/)
})

test("invalid imports fail closed and blocked grandchildren surface first", () => {
  const [a, b, c, d] = sessions()
  const blocked = { ...c, status: "blocked", parent: b.id }
  const middle = { ...b, parent: a.id }
  const { roots } = discover([d, blocked, middle, a])
  assert.equal(roots[0].overall, "blocked")
  assert.equal(roots[0].children[0].children[0].id, c.id)
  assert.throws(() => discover([a, a]), /unique/)
  assert.throws(() => discover([blocked]), /parent/)
  assert.throws(() => discover([middle, { ...a, parent: b.id }]), /circular/)
  assert.throws(() => discover([a, { ...middle, repo: "other" }]), /parent/)
  assert.throws(() => discover([d, { ...a, heldOut: true }]), /one held-out/)
  assert.throws(() => discover([a, { ...middle, heldOut: true }]), /whole parent/)
  assert.throws(() => discover([{ ...a, progress: 101 }]), /fields/)
  assert.throws(() => discover([{ ...a, steps: ["test", privateText] }]), /fields/)
  assert.throws(() => discover([]))
})

test("CLI reads only the selected native session and exports a redacted skill after a passing replay", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "factory-discovery-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, "session.json")
  const cli = (input, ...options) => {
    writeFileSync(file, typeof input === "string" ? input : JSON.stringify(input))
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "discovery-cli.mjs"), ...options, file],
      { encoding: "utf8" }
    )
    assert.ok(!(stdout + stderr).includes(privateText))
    return { status, stdout }
  }
  const call = (payload) => JSON.stringify({ type: "response_item", payload })
  const codex = [
    call({ type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: "cat " + privateText }) }),
    call({ type: "custom_tool_call", name: "apply_patch", input: privateText }),
    call({ type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: "node --test" }) })
  ].join("\n")
  const claude = {
    type: "assistant",
    message: {
      content: [
        { type: "tool_use", name: "Read", input: { path: privateText } },
        { type: "tool_use", name: "Edit" },
        { type: "tool_use", name: "Bash", input: { command: "bun test" } }
      ]
    }
  }
  const gemini = {
    messages: [
      {
        type: "gemini",
        content: privateText,
        toolCalls: [
          { name: "read_file" },
          { name: "replace" },
          { name: "run_shell_command", args: { command: "npm test" } }
        ]
      }
    ]
  }
  const repeated = JSON.parse(cli(codex + "\n" + codex.split("\n").at(-1), "--capture", "codex").stdout)
  assert.deepEqual(repeated.steps, ["inspect", "edit", "test", "test"])
  const runs = sessions()
  for (const [i, [agent, file]] of Object.entries({ codex, claude, gemini }).entries()) {
    const captured = JSON.parse(cli(file, "--capture", agent).stdout)
    assert.deepEqual(captured, { agent, steps })
    Object.assign(runs[i], captured)
  }
  assert.equal(JSON.parse(cli(runs).stdout).proposals[0].savedSeconds, 120)
  assert.equal(cli(runs, "--accept", "1").stdout, discover(runs).skill(steps))
  assert.equal(cli(runs, "--accept", "2").status, 1)
  assert.equal(cli(runs.slice(0, 3), "--accept", "1").status, 1)
  assert.equal(cli(privateText, "--capture", "codex").status, 1)
  assert.equal(cli(privateText).status, 1)
})

test("phone import, child decisions, explicit transcript access, replay, acceptance, redacted download and erasure", async (t) => {
  let origin = process.env.FACTORY_DISCOVERY_URL
  if (!origin) {
    const { build } = await import("./build.mjs")
    const html = await build("smithers")
    const server = createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      res.end(html)
    })
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    t.after(() => server.close())
    origin = "http://127.0.0.1:" + server.address().port
  }
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 320, height: 740 },
    colorScheme: "dark",
    serviceWorkers: "block"
  })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  await page.goto(origin + "#smithers/discovery")
  const panel = page.locator("#discovery")
  const press = (name) => panel.getByRole("button", { name, exact: true }).press("Enter")
  await press("Try example")
  await panel.getByText("Example data · 7 runs").waitFor()
  await press("Forget all")
  const requests = []
  page.on("request", (request) => requests.push(request.url()))
  const upload = (raw) =>
    panel.locator('input[type="file"]').setInputFiles({
      name: "trace.json",
      mimeType: "application/json",
      buffer: Buffer.from(raw)
    })
  await upload(privateText)
  await panel.getByText("Choose valid JSON up to 4 MiB.").waitFor()
  assert.ok(!(await panel.innerHTML()).includes(privateText))
  await upload(JSON.stringify(adversarialRuns("&".repeat(2 * 1024 * 1024))))
  await panel.getByText("Check the fields and steps in record 901.").waitFor()
  assert.ok((await panel.innerHTML()).length < 5000)
  const expanded = adversarialRuns('"'.repeat(200)).map((run) => ({ ...run, title: '"'.repeat(200) }))
  await upload(JSON.stringify(expanded))
  await panel.getByText("Select fewer sessions to display.").waitFor()
  assert.ok((await panel.innerHTML()).length < 5000)
  const runs = sessions()
  runs.push(
    { ...runs[0], id: "parent", title: "Build preview", status: "running" },
    {
      ...runs[1],
      id: "child",
      parent: "parent",
      title: "Child <img src=abc>",
      agent: "Gemini",
      status: "blocked",
      progress: 50,
      decision: "Choose a size",
      transcript: "only-after-permission"
    }
  )
  await upload(JSON.stringify(runs))
  await press("Needs you 1")
  await panel.locator("summary", { hasText: "Build preview" }).press("Enter")
  await panel.getByText("Choose a size").waitFor()
  await panel.getByText("Gemini · Mini · Needs you · 50%").waitFor()
  assert.equal(await panel.locator("img").count(), 0)
  assert.ok(!(await panel.innerHTML()).includes("only-after-permission"))
  await press("Allow transcript for this run")
  await panel.getByText("only-after-permission").waitFor()
  await press("Hide transcript")
  assert.ok(!(await panel.innerHTML()).includes("only-after-permission"))
  await panel.getByText("180s vs 300s median · 120s faster").waitFor()
  await press("Dismiss")
  await press("Undo")
  await press("Edit")
  await panel.locator("[name=steps]").fill("review edit")
  await press("Replay changes")
  assert.ok(await panel.getByRole("button", { name: "Accept" }).isDisabled())
  await press("Edit")
  await panel.locator("[name=steps]").fill("edit test")
  await press("Replay changes")
  await press("Accept")
  const downloading = page.waitForEvent("download")
  await press("Download SKILL.md")
  const artifact = await downloading
  assert.equal(artifact.suggestedFilename(), "SKILL.md")
  assert.equal(readFileSync(await artifact.path(), "utf8"), discover(runs).skill(["edit", "test"]))
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  await press("Forget all")
  assert.ok(!(await panel.innerHTML()).includes(privateText))
  assert.deepEqual(
    requests.filter((url) => /^https?:/.test(url)),
    []
  )
  assert.deepEqual(errors, [])
})
