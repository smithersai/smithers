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
    const fields = await el
      .locator(".fields input, .fields select")
      .evaluateAll((inputs) => inputs.map((element) => Math.round(element.getBoundingClientRect().bottom)))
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
  const snapshot = mcp("factory_workspace", { name: "intake" })
  assert.equal(snapshot.base, base)
  assert.match(snapshot.guide, /Suggestion intake/)
  const doc = JSON.parse(
    cli([
      "lab",
      "intake",
      JSON.stringify({
        op: "author",
        reporter: "Maintainer",
        origin: "https://example.org/report",
        title: "Two workers",
        key: "ceiling",
        value: 2,
        observed: "More than two tasks overlapped"
      })
    ])
  )
  const action = { name: "intake", base, version: doc.version, command: { op: "import", json: doc.download.text } }
  const saved = mcp("factory_action", action)
  assert.equal(saved.version, doc.version + 1)
  assert.equal(JSON.parse(cli(["lab", "intake"])).state.reports.length, 1)
  const denied = (input) =>
    JSON.parse(
      cli(
        ["mcp"],
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "factory_action", arguments: input }
        }) + "\n"
      )
    ).result
  assert.match(denied(action).content[0].text, /Workspace changed/)
  assert.match(
    denied({ ...action, version: saved.version, human: true, command: { op: "preview", id: saved.result.id } })
      .content[0].text,
    /maintainer/i
  )
  env.FACTORY_AGENT = "Codex"
  assert.equal(mcp("factory_next").yours, true)
  cli(["lab", "steering", JSON.stringify({ op: "handoff", task: "Scheduler", agent: "Codex" })])
  cli(["lab", "steering", JSON.stringify({ op: "message", text: "Keep the serial profile" })])
  const delivery = mcp("factory_report", { base, index: 0, evidence: "Traced the scheduler" })
  assert.equal(delivery.step.agent, "Gemini")
  assert.deepEqual(
    delivery.messages.map((m) => m.text),
    ["Keep the serial profile"]
  )
  assert.equal(mcp("factory_workspace", { name: "steering" }).state.messages[0].status, "delivered")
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
  assert.equal(run.after.workspaces[0].tests, 6)
  assert.equal(run.after.workspaces[1].tests, 7)
  await page.goto(origin + "/#tevm/workshop")
  await el.locator("#impact b").waitFor()
  const tevm = await download("Download runner")
  const report = JSON.parse(
    execFileSync(process.execPath, [tevm, "propose", "chainId", "3100", "Use our test network"], {
      env,
      encoding: "utf8"
    })
  )
  assert.equal(report.run.after.workspaces[1].tests, 7)
  for (const proposal of [run, report.run])
    for (const workspace of proposal.after.workspaces) {
      assert.ok(workspace.manifest.executed.includes("consumer package contract"))
      assert.ok(workspace.manifest.complete)
    }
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

test("outside examples survive deduplication and a fold, while stale writes and agent approvals fail", async () => {
  for (const product of ["smithers", "tevm"]) {
    let book = w.start(product)
    const send = async (op, fields = {}, human = true) => {
      const { base, version } = w.lab.read(book)
      const change = await w.lab.apply(book, { name: "intake", command: { op, ...fields }, base, version }, human)
      book = JSON.parse(JSON.stringify(change.book))
      return change.reply
    }
    const key = product === "smithers" ? "ceiling" : "stride"
    const original = w.lab.read(book)
    const suggestion = {
      reporter: "Community",
      origin: "https://example.org/a",
      title: "<img onerror=alert(1)>",
      key,
      value: 2,
      observed: "Expected two"
    }
    const { download } = await send("author", suggestion, false)
    assert.equal(book.runs.length, 0)
    await assert.rejects(
      w.lab.apply(book, { ...original, name: "intake", command: { op: "import", json: download.text } }),
      /changed/
    )
    const {
      result: { id, source }
    } = await send("import", { json: download.text }, false)
    await send("import", { json: download.text }, false)
    assert.equal(book.lab.intake.reports.length, 1)
    assert.equal(book.lab.intake.sources.length, 1)
    assert.doesNotMatch(await w.lab.render(book, "intake"), /<img onerror/)
    assert.equal(book.runs.length, 0)
    await assert.rejects(send("preview", { id }, false), /maintainer/i)
    const preview = await send("preview", { id })
    assert.equal(preview.result.evidence.passed, true)
    await send("confirm", { id, source, note: "Verified in preview" }, false)
    const promote = { id, reason: "Keep this example" }
    await assert.rejects(send("promote", promote, false), /maintainer/i)
    const accepted = await send("promote", promote)
    assert.equal(book.accepted.length, 0)
    await send("policy", { protect: true, autoReplies: false, retries: 2 })
    const accept = async (run) => {
      book = await w.approve(w.record(book, run), run.key, run.receipt)
    }
    await accept(w.lookup(book, accepted.key))
    const verify = (proposal) => w.verify(book, { base: w.head(book), reason: "test", ...proposal }, "test")
    await accept(await verify({ op: "change", key: product === "smithers" ? "jobs" : "chainId", value: 1 }))
    await accept(await verify({ op: "fold" }))
    assert.equal(w.current(book).length, 1)
    assert.equal(book.lab.intake.fixtures[0].sourceIds[0], source)
    await assert.rejects(accept(await verify({ op: "change", key, value: 3 })), /Protected examples/)
    const removal = await w.lab.apply(
      book,
      { ...w.lab.read(book), name: "simplify", command: { op: "challenge", index: 0 } },
      true
    )
    assert.ok(removal.reply.result.checks.some((c) => c.observed !== c.want))
    assert.deepEqual(removal.book.accepted, book.accepted)
  }
})

test("all workspace tools are reachable on narrow and wide screens without losing the selected repository", async (t) => {
  const page = await browser.newPage()
  t.after(() => page.close())
  const errors = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.setDefaultTimeout(4000)
  const el = page.locator("#projects")
  for (const width of [375, 1280]) {
    const product = width === 375 ? "tevm" : "smithers"
    await page.setViewportSize({ width, height: 850 })
    await page.goto(origin + "/#" + product + "/issues")
    await el.getByText("Suggest behavior", { exact: true }).click()
    for (const [name, title] of Object.entries(w.lab.labels)) {
      await el.locator('.lab-nav a[href$="lab-' + name + '"]').click()
      await el.getByRole("heading", { name: title, exact: true }).first().waitFor()
      assert.equal(await el.locator(".lab-nav [aria-current]").innerText(), title)
      assert.ok(
        (await el.locator(".lab-content form[data-op]").count()) > 0 || name === "simplify" || name === "coverage",
        name
      )
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, name)
      assert.equal(await el.locator(".lab-content").evaluate((x) => x.scrollWidth <= x.clientWidth + 1), true, name)
    }
    await el.getByText("Back to changes", { exact: true }).click()
    await el.locator("#proposal").waitFor()
  }
  assert.deepEqual(errors, [])
})

test("captured behavior runs on both real clients and catches a known defect", async () => {
  for (const id of ["smithers", "tevm"]) {
    let b = w.start(id)
    const act = async (command) => {
      const response = await w.lab.apply(b, { ...w.lab.read(b), name: "sequences", command }, true)
      b = JSON.parse(JSON.stringify(response.book))
      return response.reply.result
    }
    const key = id === "smithers" ? "ceiling" : "stride"
    const run = await w.verify(b, { op: "change", key, value: 2, base: w.head(b), reason: "Limit to two" }, "test")
    b = await w.approve(w.record(b, run), run.key, run.receipt)
    for (const profile of ["default", id === "smithers" ? "serial" : "effect"]) {
      const result = await act({ op: "capture", key, profile })
      assert.equal(result.status, "pass", JSON.stringify(result))
    }
    const mutation = await act({ op: "mutate", id: b.lab.sequences.cases[0].id, original: true })
    assert.equal(mutation.status, "caught", JSON.stringify(mutation))
    await act({ op: "policy", enabled: true })
    const bad = await w.verify(b, { op: "restore", index: 0, base: w.head(b), reason: "Undo" }, "test")
    await assert.rejects(w.approve(w.record(b, bad), bad.key, bad.receipt), /Sequence approval/)
  }
})

test("reporter tries an output, imports a file, previews the checks and sends the candidate for human review", async (t) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 820 } })
  t.after(() => page.close())
  page.setDefaultTimeout(5000)
  const el = page.locator("#projects")
  await page.goto(origin + "/#smithers/workshop/lab-intake")
  const form = (op) => el.locator('form[data-op="' + op + '"]').first()
  const open = async (op) =>
    form(op).evaluate((f) => {
      for (let e = f; e; e = e.parentElement) if (e.tagName === "DETAILS") e.open = true
    })
  await open("author")
  const author = form("author")
  const text = "Previously saw 64 tasks overlap"
  for (const [name, value] of Object.entries({
    reporter: "Reporter",
    title: "Limit this runner",
    origin: "https://example.com/runner",
    observed: text,
    value: "2"
  })) {
    await author.locator('[name="' + name + '"]').fill(value)
  }
  await author.locator("select[name=key]").selectOption("ceiling")
  await author.getByText("Try this value").click()
  await el.getByText("Preview passed").waitFor()
  assert.equal(await author.locator("textarea").inputValue(), text)
  await el.getByText("64 requested").first().waitFor()
  const [file] = await Promise.all([page.waitForEvent("download"), author.getByText("Download suggestion").click()])
  await el.getByText("Suggestion file ready").waitFor()
  await open("import")
  await form("import")
    .locator("[type=file]")
    .setInputFiles(await file.path())
  await page.waitForFunction(() =>
    document.querySelector("#projects").shadowRoot.querySelector("textarea[name=json]")?.value.includes("runner")
  )
  await form("import").locator("button").click()
  await open("preview")
  await form("preview").locator("button").click()
  await el.getByText("Contract preview finished").waitFor()
  await open("promote")
  await form("promote").locator("[name=reason]").fill("Protect small machines")
  await form("promote").locator("button").click()
  await el.locator(".lab-note a").click()
  await el.getByText("Accept rule", { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
})

test("a paused queue drains, preserves one review, and reopens after lowering the worker ceiling", async () => {
  let b = w.start("smithers")
  const act = async (command, human = true) => {
    const change = await w.lab.apply(b, { ...w.lab.read(b), name: "dispatch", command }, human)
    b = JSON.parse(JSON.stringify(change.book))
    return change.reply
  }
  const {
    result: { id }
  } = await act({ op: "enqueue", title: "Limit", key: "ceiling", value: 2, reason: "Small runner" }, false)
  const {
    result: { token }
  } = await act({ op: "start", id }, false)
  await act({ op: "pause" })
  await assert.rejects(act({ op: "release" }), /active/)
  await act({ op: "checkpoint", id, token }, false)
  await assert.rejects(act({ op: "propose", id }), /review/)
  await act({ op: "review", id, decision: "approved" })
  const { key } = await act({ op: "propose", id })
  const run = w.lookup(b, key)
  b = await w.approve(b, key, run.receipt)
  await act({ op: "sync" })
  assert.equal(b.lab.dispatch.jobs[0].status, "done")
  await act({ op: "release" })
  assert.equal(b.lab.dispatch.paused, false)
  assert.equal(b.runs.length, 1)
})

test("decision ownership, outdated references and pending rehearsals survive a change of base", async () => {
  let book = w.start("tevm")
  const act = async (command, human = true) => {
    const c = await w.lab.apply(book, { name: "rulings", command, ...w.lab.read(book) }, human)
    book = JSON.parse(JSON.stringify(c.book))
    return c.reply
  }
  const suggest = (value, scope = "repository") =>
    act({ op: "suggest", key: "stride", value, scope, reason: "Mine " + value, source: "issue <14>" }, false)
  await suggest(2, "run")
  assert.equal(book.lab.rulings.rules.length, 0)
  const { id } = (await suggest(1)).result
  const approve = { op: "approve", id, classification: "protected" }
  await assert.rejects(act(approve, false), /maintainer/)
  await act(approve)
  const { id: next } = (await suggest(2)).result
  const { id: ref } = (await act({ op: "cite", key: "stride", label: "guide", kind: "documentation" })).result
  await assert.rejects(act({ ...approve, id: next }), /Inputs changed/)
  await act({ op: "rehearse", id: next })
  const bad = await w.verify(
    book,
    { op: "change", key: "stride", base: w.head(book), value: 3, reason: "Ignore limit" },
    "test"
  )
  await assert.rejects(w.approve(w.record(book, bad), bad.key, bad.receipt), /protected decision/)
  const proposed = await act({ ...approve, id: next })
  const r = w.lookup(book, proposed.key)
  await assert.rejects(w.approve(book, r.key, r.receipt), /outdated references/)
  await act({ op: "ack", id: ref, version: next, receipt: "guide update" })
  book = await w.approve(book, r.key, r.receipt)
  const snapshot = (await act({ op: "inspect" }, false)).result
  assert.equal(snapshot.active[0].author, "Agent")
  assert.equal(snapshot.active[0].approvedBy, "Maintainer")
  assert.equal(snapshot.stale.length, 0)
  assert.equal(book.lab.rulings.rules[0].successor, next)
  assert.equal(w.settings(book.id, w.current(book)).stride, 2)
})

test("resubmit a reviewed queue item after a sibling lands, with no duplicate submission on the same base", async () => {
  let book = w.start("tevm")
  const act = async (command) => {
    const change = await w.lab.apply(book, { name: "dispatch", command, ...w.lab.read(book) }, true)
    book = JSON.parse(JSON.stringify(change.book))
    return change.reply
  }
  const proposal = async (id) => {
    const { token } = (await act({ op: "start", id })).result
    await act({ op: "checkpoint", id, token })
    await act({ op: "review", id, decision: "approved" })
    const { key } = await act({ op: "propose", id })
    return w.lookup(book, key)
  }
  const create = async (key) => (await act({ op: "enqueue", title: key, key, value: 2, reason: key })).result.id
  const first = await proposal(await create("stride"))
  const second = await create("chainId")
  const stale = await proposal(second)
  book = await w.approve(book, first.key, first.receipt)
  await act({ op: "replay", id: second })
  const current = await proposal(second)
  assert.notEqual(current.key, stale.key)
  await assert.rejects(act({ op: "propose", id: second }), /already attempted/)
  book = await w.approve(book, current.key, current.receipt)
  assert.equal(book.accepted.length, 2)
})

test("coverage approval checks the reviewed receipt and a separate live measurement", async () => {
  let book = w.start("smithers")
  const run = await w.verify(
    book,
    { base: w.head(book), op: "change", key: "jobs", value: 3, reason: "Three slots", issue: 12 },
    "test"
  )
  book = w.record(book, run)
  const act = async (command, human = true) => {
    const change = await w.lab.apply(book, { name: "coverage", command, ...w.lab.read(book) }, human)
    book = JSON.parse(JSON.stringify(change.book))
    return change.reply.result
  }
  await act({ op: "policy", required: true })
  await assert.rejects(w.approve(book, run.key, run.receipt), /complete and approve/)
  const { review } = await act({
    op: "open",
    title: "Use three slots",
    ticket: 12,
    run: run.key,
    assumptions: "Check scheduler"
  })
  const evidence = await act({ op: "measure", review })
  assert.notEqual(evidence.executionId, run.after.executionId)
  assert.equal(evidence.ready, true)
  const decide = { op: "decide", review, decision: "approved", note: "Verified slot count" }
  await assert.rejects(act(decide, false), /maintainer/i)
  await act(decide)
  const accepted = await w.approve(book, run.key, run.receipt)
  assert.equal(w.head(accepted), run.key)
})

function workspaceDriver(id) {
  let book = w.start(id)
  return {
    get book() {
      return book
    },
    async do(name, command, human = true) {
      const response = await w.lab.apply(book, { ...w.lab.read(book), name, command }, human)
      book = JSON.parse(JSON.stringify(response.book))
      return response.reply
    },
    async accept(key) {
      book = await w.approve(book, key, w.lookup(book, key).receipt)
    }
  }
}

test("a published workflow proposes its reviewed assignments, stop fences writes, resume rechecks evidence", async () => {
  const driver = workspaceDriver("smithers")
  const { guide } = w.lab.read(driver.book, "catalog")
  // Exercise the exact published guide as payloads without invoking a shell.
  const commands = [...guide.matchAll(/lab catalog '(.+)'/g)].slice(0, 5).map(([, json]) => JSON.parse(json))
  assert.equal(commands.length, 5)
  for (const command of commands.slice(0, 4)) await driver.do("catalog", command)
  const { key } = await driver.do("catalog", commands[4], false)
  const run = w.lookup(driver.book, key)
  assert.equal(run.input.issue, 58)
  assert.deepEqual(run.steps, commands[1].json.tests[0].expected.steps)
  await driver.do("steering", { op: "stop" })
  await assert.rejects(driver.accept(key), /Stopped/)
  await assert.rejects(driver.do("catalog", commands[4], false), /Stopped/)
  await assert.rejects(driver.do("steering", { op: "resume" }, false), /maintainer/i)
  await driver.do("steering", { op: "resume" })
  const [method, approve, , gate] = [...w.lab.read(driver.book, "costs").guide.matchAll(/lab costs '(.+)'/g)].map(
    ([, json]) => JSON.parse(json)
  )
  await driver.do("costs", method)
  await driver.do("costs", approve)
  await driver.do("costs", gate)
  await assert.rejects(driver.accept(key), /measured evidence/i)
  await driver.do("costs", { op: "policy", enabled: "off" })
  await driver.accept(key)
  assert.deepEqual(w.playbook(driver.book), run.steps)
})

test("editing a generated range reuses untouched inspections and gets a new execution before approval", async () => {
  for (const [product, rule] of [
    ["smithers", "jobs"],
    ["tevm", "chainId"]
  ]) {
    const driver = workspaceDriver(product)
    const doOp = (op, params = {}) => driver.do("outputs", { op, ...params })
    const { result } = await doOp("select", { revision: driver.book.revision })
    const span = result.spans.find((s) => s.keys.length === 1 && s.keys[0] === rule)
    assert.ok(span)
    const prior = await doOp("check")
    await doOp("stage", { span: span.id, value: 2, reason: "Review the generated setting" })
    const after = await doOp("check")
    assert.notEqual(prior.result.executionId, after.result.executionId)
    assert.ok(after.result.nodes.some((n) => n.reused))
    assert.ok(after.result.nodes.some((n) => !n.reused))
    const { key } = await doOp("propose")
    await driver.accept(key)
    assert.equal(w.settings(product, w.current(driver.book))[rule], 2)
    await assert.rejects(doOp("propose"), /base changed/i)
  }
})

test("a sweep can propose only a redundant rule and leaves the decision to the reviewer", async () => {
  const d = workspaceDriver("smithers")
  for (const value of [2, 3]) {
    const run = await w.verify(
      d.book,
      { op: "change", base: w.head(d.book), key: "jobs", value, reason: "Update default" },
      "test"
    )
    const initial = w.record(d.book, run)
    const accepted = await w.approve(initial, run.key, run.receipt)
    Object.assign(d.book, accepted)
  }
  assert.deepEqual((await d.do("simplify", { op: "sweep" }, false)).result.candidates, [0])
  await assert.rejects(d.do("simplify", { op: "propose", index: 1 }), /change the contract/)
  const { key } = await d.do("simplify", { op: "propose", index: 0 }, false)
  assert.equal(w.current(d.book).length, 2)
  await d.accept(key)
  assert.equal(w.current(d.book).length, 1)
  assert.equal(w.current(d.book)[0].set.jobs, 3)
})

test("two independent restores of an accepted recipe keep their drafts through replacement", async () => {
  const d = workspaceDriver("tevm")
  const run = await w.verify(
    d.book,
    { op: "change", base: w.head(d.book), key: "stride", value: 2, reason: "Mine in pairs" },
    "test"
  )
  Object.assign(d.book, await w.approve(w.record(d.book, run), run.key, run.receipt))
  const doOp = (op, params = {}) => d.do("environments", { op, ...params })
  await doOp("register", { name: "Test", purpose: "maintenance", status: "available" })
  const environment = d.book.lab.environments.environments[0].id
  await doOp("select", { environment })
  const {
    result: { id: snapshot }
  } = await doOp("capture", { name: "Current" })
  const { download } = await doOp("export", { snapshot })
  assert.doesNotMatch(download.text, /activity|lab|token|password/i)
  const {
    result: { id: draft }
  } = await doOp("restore", { snapshot, name: "One" })
  const {
    result: { id: other }
  } = await doOp("restore", { snapshot, name: "Two" })
  await doOp("edit", { draft, key: "stride", value: 3, reason: "Mine in threes" })
  await doOp("edit", { draft: other, key: "stride", value: 4, reason: "Mine in fours" })
  await doOp("terminate", { draft })
  await assert.rejects(doOp("rerun", { draft }))
  await doOp("attach", { draft })
  assert.equal((await doOp("rerun", { draft })).result.passed, true)
  const { key } = await doOp("propose", { draft })
  assert.equal(w.lookup(d.book, key).input.value, 3)
  assert.equal(d.book.lab.environments.drafts[1].input.value, 4)
  assert.equal(w.settings("tevm", w.current(d.book)).stride, 2)
})

test("a new maintainer can set up a workflow and request review without writing JSON", async (t) => {
  const page = await browser.newPage({ viewport: { width: 375, height: 840 } })
  t.after(() => page.close())
  page.setDefaultTimeout(10000)
  await page.goto(origin + "/#tevm/workshop/lab-catalog")
  const el = page.locator("#projects")
  await el.getByText("Review mine-batch", { exact: true }).click()
  await el.getByText("Add starter workflow", { exact: true }).click()
  const form = el.locator('form[data-op="run"]')
  await form.locator("input[name=reason]").fill("Report the mined block count")
  await form.locator("button").click()
  await el
    .getByText(/Review proposal →/)
    .first()
    .click()
  await el.getByText("Accept rule", { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375)
})

test("only a changed dependency invalidates a pending answer and a worker's review", async () => {
  const d = workspaceDriver("tevm")
  const seed = await w.verify(
    d.book,
    { op: "change", key: "stride", base: w.head(d.book), reason: "Batch", value: 2 },
    "test"
  )
  Object.assign(d.book, w.record(d.book, seed))
  const focus = { op: "focus", run: seed.key, rule: "stride", path: "", question: "Mine two?" }
  await d.do("steering", focus)
  for (const key of ["stride", "chainId"]) {
    await d.do("dispatch", { op: "enqueue", key, title: key, value: 2, reason: "Test rule" })
    const {
      result: { id, token }
    } = await d.do("dispatch", { op: "start" })
    await d.do("dispatch", { op: "checkpoint", id, token })
  }
  await d.do("steering", { op: "draft", id: "other", text: "Unrelated task" })
  const confirm = { op: "confirm", text: "Ready" }
  await d.do("steering", confirm)
  const {
    result: { id }
  } = await d.do("rulings", {
    op: "suggest",
    key: "stride",
    value: 2,
    scope: "repository",
    reason: "Batch requests",
    source: "Test"
  })
  await d.do("rulings", { op: "approve", id, classification: "protected" })
  assert.deepEqual(w.lab.read(d.book, "steering").question.changed, ["stride"])
  await assert.rejects(d.do("steering", confirm), /question changed/)
  await d.do("steering", focus)
  await d.do("steering", confirm)
  const { updates, state } = w.lab.read(d.book, "dispatch")
  assert.deepEqual(
    updates.map((u) => u.key),
    ["stride"]
  )
  const review = (id) => d.do("dispatch", { op: "review", id, decision: "approved" })
  await assert.rejects(review(state.jobs[0].id), /Ruling changed/)
  await review(state.jobs[1].id)
})

test("Escape cancels a pending speech permission and takes practice back from the agent", async (t) => {
  const page = await browser.newPage({ userAgent: "Test browser", viewport: { width: 400, height: 840 } })
  t.after(() => page.close())
  page.setDefaultTimeout(10000)
  await page.addInitScript(() => {
    window.started = 0
    window.SpeechRecognition = class {
      get processLocally() {
        return true
      }
      set processLocally(value) {
        if (!value) throw Error("Network speech must stay disabled")
      }
      static available() {
        return new Promise((r) => (window.allow = () => r("available")))
      }
      start() {
        window.started++
      }
      abort() {}
    }
  })
  await page.goto(origin + "/#smithers/workshop/lab-steering")
  const el = page.locator("#projects")
  const teach = el.locator('form[data-op="teach"]')
  await teach.locator('[name="reason"]').fill("Test the peak")
  await el.getByText("Dictate", { exact: true }).click()
  await el.getByText("Cancel dictation", { exact: true }).waitFor()
  await page.keyboard.press("Escape")
  await page.evaluate(() => window.allow())
  assert.equal(await page.evaluate(() => window.started), 0)
  await teach.locator('[name="value"]').fill("2")
  await teach.locator("button").click()
  await el.getByText(/Practice opened/).waitFor()
  await page.keyboard.press("Escape")
  await el.getByText(/you have control/).waitFor()
  const practice = el.locator('form[data-op="practice"]')
  await practice.locator("textarea").fill(JSON.stringify({ jobs: 2, ceiling: 64 }))
  await practice.locator("button").click()
  await el.getByText("Both practice checks passed", { exact: true }).waitFor()
})

test("a green ceiling change cannot override protected default behavior, including after a retirement", async () => {
  const d = workspaceDriver("smithers")
  const act = (op, data = {}) => d.do("rulings", { op, ...data })
  async function rule(classification) {
    const {
      result: { id }
    } = await act("suggest", {
      key: "jobs",
      value: 4,
      scope: "repository",
      source: "Small runner",
      reason: "Four available slots"
    })
    await act("approve", { id, classification })
    return id
  }
  const first = await rule("protected")
  const reference = await act("cite", { key: "jobs", kind: "documentation", label: "Capacity" })
  const run = await w.verify(
    d.book,
    { base: w.head(d.book), op: "change", key: "ceiling", value: 2, reason: "Reduce slots" },
    "test"
  )
  assert.ok(run.after.passed)
  Object.assign(d.book, w.record(d.book, run))
  await assert.rejects(d.accept(run.key), /protected decision for jobs/)
  await act("retire", { id: first, reason: "Review capacity" })
  await act("ack", { id: reference.result.id, version: "", receipt: "Temporarily unlinked" })
  const second = await rule("guidance")
  assert.match(await w.lab.render(d.book, "rulings"), /Previously retired/)
  await act("ack", { id: reference.result.id, version: second, receipt: "Linked again" })
  await d.accept(run.key)
  const entry = (await act("inspect")).result.bindings[0]
  assert.equal(entry.observed, 2)
  assert.equal(entry.review, true)
  assert.equal(entry.locations[0].symbol, "execute")
  assert.match(await w.lab.render(d.book, "rulings"), /Review explanation/)
})
