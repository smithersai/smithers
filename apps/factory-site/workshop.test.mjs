import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { once } from "node:events"
import { test, after, before } from "node:test"
import { chromium } from "playwright"
import { build } from "./build.mjs"

const folder = mkdtempSync(resolve(tmpdir(), "factory-review-"))
let w, origin, browser, server, source, bytes
before(async () => {
  const html = await build("smithers")
  const core = html.match(/"core":"([a-zA-Z0-9+/=]+)"/)[1]
  source = html
  bytes = core
  writeFileSync(resolve(folder, "core.mjs"), Buffer.from(core, "base64"))
  w = (await import(resolve(folder, "core.mjs"))).workshop
  server = createServer((_, res) => res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html))
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  origin = "http://127.0.0.1:" + server.address().port
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH })
})
after(async () => {
  await browser?.close()
  server?.close()
  rmSync(folder, { recursive: true, force: true })
})
test("compare, stale evidence, fold, split, reorder, restore, reversal and tamper checks", async () => {
  let b = w.start("smithers")
  const propose = (key, value) =>
    w.verify(b, { base: w.head(b), op: "change", key, value, reason: "Budget " + value }, "test")
  const accept = async (r) => {
    b = await w.approve(w.record(b, r), r.key, r.receipt)
  }
  const edit = (op, index) => w.verify(b, { base: w.head(b), op, index, reason: op }, "test")
  const old = await propose("jobs", 3)
  const a = await propose("ceiling", 2)
  assert.equal(a.before.passed, false)
  assert.equal(a.after.passed, true)
  assert.equal(a.after.checks[1][3][1], 1)
  await assert.rejects(propose("constructor", 1))
  await assert.rejects(propose("jobs", "4"))
  b = w.record(b, old)
  await accept(a)
  await assert.rejects(w.approve(b, old.key, old.receipt), /Stale/)
  await assert.rejects(propose("jobs", 4), /ceiling/)
  await accept(await propose("jobs", 2))
  await accept(await edit("up", 1))
  await assert.rejects(edit("remove", 1), /bytes/)
  const fold = await edit("fold")
  assert.equal(fold.stack.length, 1)
  assert.deepEqual(fold.stack[0].sources, [1, 2])
  assert.equal(fold.output, w.lookup(b, w.head(b)).output)
  await accept(fold)
  const split = await edit("split", 0)
  assert.equal(split.prefixes.length, 1)
  await accept(split)
  await accept(await propose("jobs", 1))
  const reversal = await propose("jobs", 2)
  assert.equal(reversal.reversal.length, 2)
  await accept(reversal)
  const recipe = w.exportRecipe(b)
  assert.deepEqual(w.exportRecipe(await w.replay(recipe)), recipe)
  recipe.decisions[0].output = "tampered"
  await assert.rejects(w.replay(recipe), /mismatch/)
  const restore = await edit("restore", 0)
  assert.deepEqual(restore.stack, [])
  await accept(restore)
  assert.deepEqual(w.current(b), [])
})
test("exported code and new regression tests run from an empty directory", async () => {
  for (const id of ["smithers", "tevm"]) {
    const book = w.start(id)
    const run = await w.verify(
      book,
      {
        base: w.head(book),
        op: "change",
        reason: "Batch size",
        key: id === "smithers" ? "ceiling" : "stride",
        value: 3
      },
      "test"
    )
    assert.equal(run.before.passed, false)
    assert.equal(run.after.passed, true)
    assert.equal(run.digests.length, 2)
    for (const [i, steps] of w.files(id, run.stack).entries()) {
      const dir = mkdtempSync(resolve(folder, id))
      const { mkdirSync } = await import("node:fs")
      for (const sub of ["src", "tests", "docs"]) mkdirSync(resolve(dir, sub))
      for (const { path, text } of steps) writeFileSync(resolve(dir, path), text)
      if (id === "tevm" && i === 1) {
        const { transform } = await import("esbuild")
        const { symlinkSync } = await import("node:fs")
        const body = readFileSync(resolve(dir, "src/index.vibe"), "utf8")
        writeFileSync(resolve(dir, "src/index.js"), (await transform(body, { loader: "ts", format: "esm" })).code)
        symlinkSync(resolve(import.meta.dirname, "../../node_modules"), resolve(dir, "node_modules"), "dir")
      }
      const result = execFileSync(process.execPath, ["--test", "tests/*.test.mjs"], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, NODE_TEST_CONTEXT: undefined }
      })
      assert.match(result, /fail 0/)
    }
  }
})
test("editing feedback keeps both file previews open through validation and resize", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1240, height: 882 } })
  t.after(() => page.close())
  page.setDefaultTimeout(6000)
  const el = page.locator("#projects")
  await page.goto(origin)
  await el.getByText("Edit & rebuild").click()
  await el.locator("#impact b").waitFor()
  const previewFiles = el.locator("#impact details")
  await previewFiles.locator("summary").click()
  const reason = el.locator("#proposal textarea[name=reason]")
  const value = el.locator("#proposal [name=value]")
  const initial = await value.inputValue()
  const feedback = await reason.inputValue()
  await value.fill("")
  await el.locator("#impact[data-invalid]").waitFor()
  await value.fill(initial)
  await reason.fill(feedback + "\nCheck the block count.")
  assert.ok(await previewFiles.evaluate((element) => element.open))
  assert.equal(await el.locator(".impact-profiles pre:visible").count(), 2)
  assert.equal(await el.locator(".impact-values strong").textContent(), initial)
  for (const width of [320, 390, 1024, 1240]) {
    await page.setViewportSize({ width, height: 882 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    const fields = await el.locator(".fields input, .fields select").evaluateAll((inputs) =>
      inputs.map((element) => Math.round(element.getBoundingClientRect().bottom)))
    assert.equal(fields[1], fields[2])
    if (width >= 1024) assert.equal(fields[0], fields[1])
    assert.ok(await reason.evaluate((element) => element.scrollHeight <= element.clientHeight + 1))
  }
})

test("browser builds and accepts, isolated MCP client resumes, only the unlocked reviewer can approve", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1240, height: 882 } })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on("pageerror", (e) => errors.push(e.message))
  const el = page.locator("#projects")
  await page.goto(origin)
  await el.getByText("Edit & rebuild").click()
  await el.locator("#impact b").waitFor()
  if (process.env.WORKSHOP_SHOTS) await page.screenshot({ path: resolve(process.env.WORKSHOP_SHOTS, "workshop.png") })
  await el.locator("textarea[name=reason]").fill("Review the batch.\nPreserve the block count.")
  await el.getByText("Assign a workflow").click()
  await el.locator("select[name=procedure]").selectOption("0")
  await el.locator("[data-action=edit]").selectOption("Gemini")
  await el.getByText("Rebuild both profiles").click()
  await el.getByText("Accept rule", { exact: true }).waitFor()
  if (process.env.WORKSHOP_SHOTS) await page.screenshot({ path: resolve(process.env.WORKSHOP_SHOTS, "evidence.png") })
  await el.getByText("Accept rule", { exact: true }).click()
  await el.getByText(/Accepted · v1/).waitFor()
  await page.reload()
  await el.getByText(/Accepted · v1/).waitFor()
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 810 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
  }
  async function download(label) {
    const [file] = await Promise.all([page.waitForEvent("download"), el.getByText(label, { exact: true }).click()])
    const path = resolve(folder, file.suggestedFilename())
    await file.saveAs(path)
    return path
  }
  const recipe = await download("Save recipe")
  const script = await download("Download runner")
  const probe = createServer()
  probe.listen(0, "127.0.0.1")
  await once(probe, "listening")
  const port = probe.address().port
  probe.close()
  const env = { ...process.env, FACTORY_HOME: folder, FACTORY_PORT: String(port) }
  const cli = (args, input) =>
    execFileSync(process.execPath, [script, ...args], { env, encoding: "utf8", input, maxBuffer: 1000000 })
  const mcp = (name, args) =>
    JSON.parse(
      JSON.parse(
        cli(
          ["mcp"],
          JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) + "\n"
        )
      ).result.content[0].text
    )
  const adopted = JSON.parse(cli(["adopt", recipe]))
  assert.equal(adopted.accepted.length, 1)
  const { base } = mcp("factory_status")
  env.FACTORY_AGENT = "Codex"
  assert.equal(mcp("factory_next").yours, true)
  assert.equal(mcp("factory_report", { base, index: 0, evidence: "Traced the scheduler" }).step.agent, "Gemini")
  assert.equal(mcp("factory_next").yours, false)
  env.FACTORY_AGENT = "Gemini"
  assert.equal(mcp("factory_next").yours, true)
  const args = { base, key: "jobs", value: 1, reason: "Caller requests serial execution" }
  const { review, run } = mcp("factory_propose", args)
  assert.equal(mcp("factory_propose", args).run.receipt, run.receipt)
  assert.equal(mcp("factory_review", { key: run.key }).run.receipt, run.receipt)
  assert.equal(mcp("factory_status").accepted.length, 1)
  const child = spawn(process.execPath, [script, "serve"], { env, stdio: ["ignore", "pipe", "ignore"] })
  t.after(() => child.kill())
  const [data] = await once(child.stdout, "data")
  const unlock = data.toString().trim()
  assert.equal((await fetch(new URL("/review", unlock), { method: "POST" })).status, 403)
  await page.goto(unlock)
  await el.locator("#impact b").waitFor()
  await page.goto(review)
  await el.getByText("Accept rule", { exact: true }).click()
  await el.getByText(/Accepted · v2/).waitFor()
  assert.equal(mcp("factory_status").accepted.at(-1), run.key)
  assert.equal(
    JSON.parse(cli(["rebuild"]))[0]
      .find((x) => x.id === "rules")
      .text.includes('"jobs": 1'),
    true
  )
  assert.equal(run.after.workspaces[0].tests, 5)
  assert.equal(run.after.workspaces[1].tests, 6)
  await page.goto(origin + "/#tevm/workshop")
  await el.locator("#impact b").waitFor()
  const tevm = await download("Download runner")
  const report = JSON.parse(
    execFileSync(process.execPath, [tevm, "propose", "chainId", "3100", "Use our test network"], {
      env,
      encoding: "utf8"
    })
  )
  assert.equal(report.run.after.workspaces[1].tests, 6)
  assert.deepEqual(errors, [])
  await page.close()
})

test("Cloud command is pinned, runs against a local copy, and rejects divergent receipts", async () => {
  const { cloudCheck } = await import("./workshop-node.mjs")
  const book = w.start("tevm")
  const run = await w.verify(
    book,
    { base: w.head(book), op: "change", reason: "Secret / private text", key: "stride", value: 4 },
    "test"
  )
  const verified = w.record(book, run)
  const env = { FACTORY_TOKEN: "private-credential", FACTORY_WORKSPACE: "cloud-test" }
  let output
  const send = async (url, opts) => {
    assert.equal(url, "https://smithers.sh/api/sandboxes/cloud-test/exec")
    assert.equal(opts.headers.authorization, "Bearer private-credential")
    const { command } = JSON.parse(opts.body)
    assert.doesNotMatch(command, /Secret|private-credential|private text/)
    const [, program, pin, payload] = command.match(/-e '([^']+)' ([0-9a-f]{64}) ([a-zA-Z0-9+/=]+)$/)
    const stub = 'globalThis.fetch=async()=>new Response((await import("node:fs")).readFileSync(0))\n'
    output = execFileSync(process.execPath, ["--input-type=module", "-e", stub + program, pin, payload], {
      input: source,
      encoding: "utf8"
    })
    return Response.json({ exitCode: 0, output, durationMs: 201 })
  }
  const receipt = await cloudCheck(w, bytes, verified, run.key, env, send)
  assert.equal(receipt.output, run.output)
  await assert.rejects(
    cloudCheck(w, bytes, verified, run.key, env, async () =>
      Response.json({ exitCode: 0, output: output.replace(run.output, "different"), durationMs: 201 })
    ),
    /differs/
  )
})

test("a public issue becomes a linked proposal without posting or interpreting its title", async () => {
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const el = page.locator("#projects")
  await page.route("https://api.github.com/**", (route) =>
    route.fulfill({ json: [{ number: 42, title: "<i>test</i> scheduling" }] })
  )
  await page.goto(origin + "/#smithers/issues")
  await el.getByText("Load public issues").click()
  await el.getByText(/#42 <i>/).click()
  assert.equal(await el.locator('[name="issue"]').inputValue(), "42")
  assert.equal(await el.locator('[name="reason"]').inputValue(), "<i>test</i> scheduling")
  await el.getByText("Rebuild both profiles").click()
  await el.getByText("Accept rule", { exact: true }).waitFor()
  await el.locator('[data-focus="nav-issues"]').click()
  await el.getByText("Linked proposals").waitFor()
  await el.getByText("smithers #42 ↗").waitFor()
  assert.equal(await el.locator("#workshop i").count(), 0)
  await page.close()
})

test("a failed host check remains reviewable and cannot authorize a decision", async () => {
  const b = w.start("smithers")
  const input = { base: w.head(b), op: "change", key: "jobs", value: 2, reason: "Peak usage" }
  await assert.rejects(
    w.verify(b, { ...input, steps: [{ action: "shell", agent: "Claude Code" }] }, "test"),
    /assignment/
  )
  await assert.rejects(w.verify(b, { ...input, issue: -10 }, "test"), /issue/)
  const clean = await w.verify(b, input, "test")
  const linked = await w.verify(b, { ...input, issue: 44 }, "test")
  assert.notEqual(clean.key, linked.key)
  w.hostCheck(async () => ({ failure: "Regression failed", tests: 0 }))
  try {
    const r = await w.verify(b, input, "test")
    const next = w.record(b, r)
    assert.equal(w.lookup(next, r.key).after.passed, false)
    await assert.rejects(w.approve(next, r.key, r.receipt), /unverified/)
  } finally {
    w.hostCheck(undefined)
  }
})
