// node --test packages/ci/scripts/splash.browser.mjs
// Set CHROMIUM_EXECUTABLE_PATH to use an existing browser instead of Playwright's bundled Chromium.
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "node:http"
import { test } from "node:test"
import { chromium } from "playwright"
import { build, indexes, writeSite } from "./site/build.mjs"
import { previewRelease } from "./site/preview.ts"
import { release } from "./site/content.mjs"

const pinned = "smithers-ci@" + previewRelease().version
const packageSpecs = text => [...text.matchAll(/smithers-ci@[^\s")]+/g)].map(([spec]) => spec)

test("Effect UI renders the public docs, matching copy and reachable local links", async () => {
  const pages = await build()
  const page = pages.get("index.html")
  assert.equal(page, await readFile(new URL("../docs/splash/index.html", import.meta.url), "utf8"))
  assert.equal(pages.has("docs/internal/contracts.html"), false)
  const prompt = pages.get("docs/getting-started/quickstart.html").match(/<p id="prompt-benchmark">(.+?)<\/p>/)[1]
  for (const path of ["docs.html", "docs/getting-started/quickstart.html"]) {
    assert.ok(pages.get(path).includes(prompt))
  }
  const affected = await readFile(new URL("../docs/getting-started/affected.md", import.meta.url), "utf8")
  const dryRun = affected.match(/^> (Preview T3 Code .+)$/m)[1]
  assert.deepEqual([...pages].filter(([, html]) => html.includes(dryRun)).map(([name]) => name), [
    "docs/getting-started/affected.html"
  ])
  assert.match(dryRun, /clean, disposable clone.*pingdotgg\/t3code.*54e2ae0ccd963c1e19487e5266994cfc7d28bb84.*parent commit/)
  assert.match(dryRun, /my checkout and CI unchanged.*smithers-ci\/SKILL.md.*pnpm setup.*uncommitted/)
  assert.ok(dryRun.includes('smthrs() { pnpm --config.verify-deps-before-run=false run smithers "$@"; }'))
  assert.ok(dryRun.includes("smthrs affected --base HEAD~1 --dry-run --explain"))
  assert.match(dryRun, /temporary Bash or zsh shell.*without editing shell startup files.*same shell.*without installing the workspace/)
  assert.doesNotMatch(dryRun, /--commits|pnpm install|pnpm smithers|smthrs check/)
  assert.match(prompt, /^Optimize my build graph with Smithers CI before benchmarking\./)
  assert.match(prompt, /trust this repository.*history.*stop before cloning, setup or execution.*Cloudflare Container.*docs\/about\/untrusted.*Inspect history/)
  assert.match(prompt, /If trust is unclear, stop before cloning, setup or execution\. Ask whether I trust this repository and its history, including the warmup and all 10 measured commits\. Wait for explicit confirmation\./)
  assert.match(prompt, /normal has zero hits.*recorded reasons.*private data.*cause is unknown/)
  assert.match(prompt, /preceding commit for warmup/)
  assert.match(prompt, /git rev-list --first-parent --count --max-count=11 HEAD.*11 first-parent commits/)
  assert.match(prompt, /Report any shortfall in history/)
  assert.match(pages.get("blog/launch.html"), /11 first-parent commits/)
  assert.match(pages.get("docs/reference/cli.html"), /bench --background --commits 10/)
  assert.match(prompt, /Report cache hits.*baseline\.counts.*normal\.counts.*warmup/)
  assert.match(prompt, /missing counts as unknown.*zero/)
  assert.match(prompt, /Keep the raw JSON outside the checkout/)
  const install = 'npm install --no-audit --no-fund --prefix "$tool" "smithers-ci@$preview"'
  const bin = '"$tool/node_modules/smithers-ci/bin/smithers-ci.mjs"'
  const stages = [
    "If tests require secrets, stop before setup",
    "npm view " + pinned + " version engines.node --json",
    install,
    '"$launcher" "$cli" --version',
    '"$launcher" "$cli" inventory --json',
    "Install only",
    '"$launcher" "$cli" --commits 1 --json',
    '"$launcher" "$cli" --commits 10 --json'
  ]
  for (const [i, stage] of stages.entries()) {
    assert.ok(prompt.includes(stage), stage)
    if (i) assert.ok(prompt.indexOf(stages[i - 1]) < prompt.indexOf(stage), stage)
  }
  assert.deepEqual(packageSpecs(prompt), [pinned, "smithers-ci@$preview"])
  assert.doesNotMatch(prompt, /Node(?:\.js)? (?:v?\d+)/i)
  assert.ok(prompt.includes("cli=" + bin))
  assert.match(prompt, /job’s Node and package manager first on PATH.*separate environments.*matrix variants/)
  const quickstart = pages.get("docs/getting-started/quickstart.html")
  const manual = quickstart.match(/npx --yes (smithers-ci@\d+[^ ]*) inventory/)[1]
  for (const args of ["inventory", "--commits 10 --json"]) {
    assert.ok(quickstart.includes("pnpm dlx " + manual + " " + args))
    assert.ok(quickstart.includes("npx --yes " + manual + " " + args))
  }
  assert.ok(quickstart.includes('(cd "$tool" &amp;&amp; ' + install.replace('"smithers-ci@$preview"', manual) + ')'))
  assert.ok(quickstart.includes("cli=" + bin))
  for (const args of ["inventory", "--commits 10 --json"]) {
    assert.ok(quickstart.includes('"$launcher" "$cli" ' + args))
  }
  assert.ok(quickstart.includes("Ignore any speedup printed for a partial run"))
  assert.match(quickstart, /<code>"comparison": null<\/code> in the JSON\s+report rules out a speedup claim/)
  assert.ok(quickstart.includes("A shallow boundary can hide the warmup commit"))
  assert.ok(pages.get("docs/troubleshooting.html").includes("no executable"))
  assert.ok(quickstart.includes('href="/docs/troubleshooting"'))
  assert.ok(quickstart.includes("The disk can still fill between checks."))
  assert.ok(quickstart.includes("A low-space stop returns exit code 4."))
  assert.match(prompt, /dependencies, reusable workflows, containers and services/)
  assert.match(prompt, /optional cache or coverage/)
  assert.match(prompt, /apply --check --json.*targetMap.targets.*inventory --json.*unsupported uses line blocks that job.*unsupported host-action line alone does not/)
  assert.match(prompt, /standalone package scripts cannot replace blocked jobs.*If no job can run.*stop/)
  assert.match(quickstart, /unsupported uses<\/code> blocks the job/)
  assert.match(quickstart, /unsupported host-action<\/code> alone does not block the job/)
  assert.match(prompt, /coverage first.*missing jobs and matrix variants/)
  assert.match(prompt, /Never infer hits from timing/)
  assert.match(prompt, /smthrs-observe stops early.*SMTHRS_OBSERVE_WITH=strace.*keep attempts separate/)
  assert.ok(prompt.includes("Verify floating and major-only selectors (like lts/* or an unpinned major) against the original CI logs across all 11 commits."))
  assert.match(prompt, /no ratio or speedup.*quote.*coverage is partial or uncertain.*warmup is missing.*tool versions differ or are unverified/)
  assert.match(prompt, /flaky: 0, mismatches: 0 or counts\.skipped: 0/)
  assert.doesNotMatch(prompt, /or `flaky` is present|or flaky is present/)
  assert.match(prompt, /runsOn.*runners.*Linux-compatible.*non-Linux/)
  assert.match(prompt, /corepack enable.*private tools directory.*corepack prepare.*bwrap --ro-bind \/ \/.*Keep the original enable step in both modes/)
  assert.match(prompt, /TMPDIR.*--jobs 1/)
  assert.match(prompt, /commits\[\]\.normal\.notReused\[\].*kept: false.*GITHUB_RUN_ID/)
  const index = indexes(pages)
  const launch = pages.get("blog/launch.html")
  assert.match(launch, /Linux with working bubblewrap/)
  // The article and the quickstart request the same JSON verdicts.
  assert.ok(launch.includes("npx --yes " + manual + " --commits 10 --json"))
  assert.doesNotMatch(launch, /Zero Stale Passes|any Linux or macOS/i)
  assert.match(index["llms.txt"], /https:\/\/ci\.smithers\.sh\/docs\/getting-started\/quickstart\)/)
  assert.doesNotMatch(index["llms.txt"], /internal|undefined/)
  assert.doesNotMatch(index["llms.txt"] + index["sitemap.xml"], /\/contact|\/invite|\/playground|opt-in preview/i)
  const invite = pages.get("invite.html")
  assert.match(invite, /name="robots" content="noindex"/)
  assert.match(invite, /without signup/i)
  assert.match(invite, /invite-only private alpha/i)
  assert.match(invite, /across coding agents and\s+GitHub/i)
  assert.match(invite, /savings.*guaranteed/i)
  assert.match(invite, /warm(up|s the cache)/i)
  for (const html of [page, launch]) assert.match(html, /href="\/invite">Request an invite/)
  assert.match(pages.get("contact.html"), /name="robots" content="noindex"/)
  assert.doesNotMatch(page, /T3 Code|t3code|Inside the benchmarks|Have your agent compare CI|With optional predictive ordering/i)
  const timings = (await readFile(new URL("../../../nix/whatsabi/results.jsonl", import.meta.url), "utf8")).trim().split("\n").map(line => JSON.parse(line))
  const total = key => timings.reduce((sum, row) => sum + row[key], 0)
  const benchmarks = pages.get("docs/about/benchmarks.html")
  for (const text of [launch, benchmarks]) {
    assert.ok(text.includes((total("baselineMs") / total("warmMs")).toFixed(2) + "×"))
    assert.match(text, /offline/)
  }
  assert.match(benchmarks, /WhatsABI · 15 pairs/)
  for (const key of ["baselineMs", "warmMs"]) {
    assert.ok(benchmarks.includes(Math.round(total(key) / timings.length).toLocaleString("en-US") + " ms"))
  }
  const repositories = pages.get("docs/about/repositories.html")
  assert.ok(repositories.includes("go test ./..."))
  assert.match(repositories, /zig build test/)
  assert.match(index["llms.txt"], /Build and test tools.*docs\/reference\/tools/)
  for (const doc of [index["llms.txt"], pages.get("docs.html"), repositories, launch]) {
    assert.doesNotMatch(doc, /(?:works with|keep using) any CI/i)
  }
  // Tool names, configuration examples and benchmark descriptions can still mention TypeScript.
  const restricted = /TypeScript[- ]only|TypeScript (?:projects?|repos?|repositor(?:y|ies)|checkouts?|build graph|ecosystem)\b/i
  for (const [name, text] of [...pages, ...Object.entries(index)]) {
    assert.doesNotMatch(text, restricted, name)
    assert.doesNotMatch(text, /\/reference\/typescript-tools/, name)
  }
  for (const file of ["../README.md", "npm-readme.md"]) {
    assert.doesNotMatch(await readFile(new URL(file, import.meta.url), "utf8"), restricted, file)
  }
  assert.ok(page.replaceAll(/<\/?span>/g, "").includes("<code>" + release.command + "</code>"))
  assert.ok(release.command.startsWith("npx --yes " + manual + " "))
  assert.match(page, /Further optimization planned/)
  assert.ok(launch.includes('src="/blog/media/schedule.png"'))
  const pairs = JSON.parse(await readFile(new URL("../benchmarks/results/2026-12-15/failure-times.json", import.meta.url), "utf8"))
  const times = Object.values(pairs).flatMap(repo => repo["4"])
  const count = sign => times.filter(([before, after]) => Math.sign(after - before) === sign).length
  assert.ok(launch.includes(count(-1) + " earlier, " + count(0) + " tied and " + count(1) + " later"))
  assert.match(pages.get("playground.html"), /name="robots" content="noindex"/)
  assert.doesNotMatch(index["sitemap.xml"] + index["llms.txt"], /strategies\/zig/)
  assert.match(pages.get("docs/about/benchmarks.html"), /first new failure/)
  const study = pages.get("docs/predictive-benchmark.html")
  const { ranked } = JSON.parse(await readFile(new URL("../benchmarks/results/2026-12-15/confidence.json", import.meta.url), "utf8"))
  const point = ranked.find(item => item.risk === 75)
  for (const n of [ranked[0].active, point.alreadyFailed, point.alreadyPassed, point.active, point.green]) {
    assert.ok(study.includes(String(n)), "Missing run count " + n)
  }
  const guide = pages.get("docs/getting-started/quickstart.html")
  assert.ok(guide.includes("POST https://bugs.smithers.sh/api/bugs"))
  assert.ok(guide.includes("HTTP 201"))
  for (const option of ["--base", "--jobs", "--fast", "--remote", "--no-cache", "--json", "SMITHERS_PR_TOKEN"]) {
    assert.ok(guide.includes(option), option)
  }
  assert.match(index["llms.txt"], /Predictive CI.*Run likely failures first/i)
  for (const [name, html] of pages) {
    const absolute = "https://ci.smithers.sh" + (name === "index.html" ? "/" : "/" + name.slice(0, -5))
    assert.ok(html.includes('<link rel="canonical" href="' + absolute + '">'))
    assert.ok(html.includes('<meta property="og:url" content="' + absolute + '">'), name)
    assert.doesNotMatch(html, /(?:<title>|property="og:title" content=")Smithers CI · Smithers CI/, name)
    const card = "https://smithers.sh/brand-assets/smithers-ci.png"
    for (const tag of ['property="og:image"', 'name="twitter:image"']) {
      assert.ok(html.includes('<meta ' + tag + ' content="' + card + '">'), name)
    }
    assert.match(html, /property="og:image:alt" content="Smithers CI/, name)
    assert.match(html, /name="twitter:card" content="summary_large_image"/, name)
    assert.match(html, /<link rel="icon" href="data:image\/svg\+xml,/, name)
    assert.match(html, /<a [^>]*href="https:\/\/smithers\.sh\/brand">Brand<\/a>/, name)
    assert.doesNotMatch(html, /opt-in preview|source preview|predictive preview/i)
    if (name === "playground.html") continue // Its hash routes are exercised in playground.browser.mjs
    if (name !== "contact.html" && name !== "invite.html") {
      assert.ok(index["sitemap.xml"].includes("<loc>" + absolute + "</loc>"))
      if (name !== "index.html") assert.ok(index["llms.txt"].includes("(" + absolute + ")"))
    }
    const markup = html.replace(/<(style|script)\b[^>]*>[^]*?<\/\1>/g, "")
    for (const [, path, id] of markup.matchAll(/href="(\/[^"#]*|)(?:#([^"]+))?"/g)) {
      if (path === "/status") continue // Worker route covered in apps/ci-site/status.eval.mjs
      const target = !path ? name : path === "/" ? "index.html" : path.slice(1) + ".html"
      assert.ok(pages.has(target), name + " → " + target)
      if (id) assert.ok(pages.get(target).includes('id="' + id + '"'), name + " → " + target + "#" + id)
    }
  }
})

test("homepage section links move the next Tab and preserve browser history", async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const url = new URL("../docs/splash/index.html", import.meta.url).href
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const page = await browser.newPage({ reducedMotion })
    await page.goto(url)
    await page.locator('.hero-actions a[href="#walkthrough"]').press("Enter")
    await page.keyboard.press("Tab")
    assert.ok(await page.locator('#walkthrough input[value="leapfrog"]').evaluate(el => el === document.activeElement), reducedMotion)
    assert.equal(page.url(), url + "#walkthrough")
    await page.locator('a[href="#top"]').press("Enter")
    await page.keyboard.press("Tab")
    assert.ok(await page.locator(".skip").evaluate(el => el === document.activeElement), reducedMotion)
    assert.equal(page.url(), url + "#top")
    await page.goBack()
    assert.equal(page.url(), url + "#walkthrough")
    await page.close()
  }
})

test("Smithers CI landing page works with a keyboard, denied clipboard access and no scripts", async (t) => {
  const pages = await build()
  const server = createServer((request, response) => {
    if (request.url === "/manual") response.setHeader("Permissions-Policy", "clipboard-write=()")
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    response.end(pages.get(request.url.slice(1) + ".html") ?? pages.get("index.html"))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => server.close())
  const origin = `http://127.0.0.1:${server.address().port}`
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ permissions: ["clipboard-read", "clipboard-write"] })
  const errors = []
  const external = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== origin) external.push(request.url())
  })
  await page.goto(origin + "/#contact")
  await page.waitForURL(origin + "/contact")
  assert.equal(await page.locator("h1").innerText(), "Work with us")
  const started = performance.now()
  await page.getByRole("link", { name: "Smithers CI home" }).click()
  const cta = page.locator("#benchmark").getByRole("button", { name: "Copy agent instructions", exact: true })
  await cta.waitFor({ state: "visible", timeout: 2000 })
  const elapsed = performance.now() - started
  t.diagnostic("Local navigation to visible copy button " + elapsed.toFixed(1) + "ms")
  assert.ok(elapsed < 2000, "local homepage must show the copy button within two seconds")
  assert.equal(await page.title(), "Smithers CI · Keep working while CI verifies")
  assert.equal(await page.locator("h1").innerText(), "Keep working while CI verifies.")
  assert.equal(await page.locator(".eyebrow").innerText(), "Drop-in CI factory · Zero checked-in config · Self-healing".toUpperCase())
  assert.match(await page.locator(".pitch .lead").innerText(), /no YAML or PACKAGE\.ts committed.*unsafe head.*safe head.*connect and approve/s)
  assert.equal(await page.locator(".logo svg.product-symbol").getAttribute("viewBox"), "0 0 64 64")
  assert.equal(await page.locator(".logo b").innerText(), "CI")
  const symbol = page.locator(".logo .smithers-s .full")
  for (const [colorScheme, color] of [["dark", "rgb(189, 170, 255)"], ["light", "rgb(97, 70, 202)"]]) {
    await page.emulateMedia({ colorScheme })
    assert.equal(await symbol.evaluate(el => getComputedStyle(el).fill), color)
    for (const primary of [".hero-actions .primary", "#benchmark .primary"]) {
      assert.equal(await page.locator(primary).evaluate(el => getComputedStyle(el).backgroundColor), "rgb(255, 220, 61)")
    }
  }
  assert.deepEqual(await page.locator("header .site-nav a").evaluateAll(links => links.map(a => [a.textContent, a.getAttribute("href")])), [
    ["How it works", "#walkthrough"], ["Docs", "/docs"], ["Benchmarks", "/docs/about/benchmarks"],
    ["Pricing", "/pricing"], ["Status", "/status"], ["Request access", "/invite"]
  ])
  assert.deepEqual(await page.locator(".hero-actions a").evaluateAll(links => links.map(a => [a.textContent, a.getAttribute("href")])),
    [["Try locally", "#attach"], ["Watch a queue recover", "#walkthrough"]])
  assert.equal(await page.getByRole("link", { name: "Launch", exact: true }).getAttribute("href"), "/blog/launch")
  assert.equal(await page.locator("#cloud a[href='/invite'], #cloud a[href='/docs/cloud']").count(), 2)

  // The illustrative chain answers the three questions in order, with a shape beside each status.
  const chain = page.getByRole("figure", { name: "No generated files to commit. Local mode never touches GitHub." })
  assert.match(await chain.locator(".tag").innerText(), /Illustrative example/)
  assert.deepEqual(await chain.locator(".positions dt").allTextContents(),
    ["↗GitHub main", "●Safe head · verified", "○Unsafe head · speculative"])
  const revisions = chain.getByRole("list", { name: "Revisions, oldest first" })
  assert.deepEqual(await revisions.locator("code").allTextContents(), ["a0000000", "b1000001", "b2000002", "c3000003", "d4000004"])
  assert.equal(await revisions.locator("li.unrun small").allTextContents().then(texts => texts.every(text => text === "UNRUN")), true)

  // The verified command, its copy button and the clipboard fallback.
  const shown = page.locator("#attach .manual-start code")
  assert.equal(await shown.textContent(), release.command)
  assert.equal(await page.locator("#attach .release-note").count(), release.attach ? 0 : 1)
  assert.match(await page.locator("#attach .prerequisites").innerText(), /Linux with bubblewrap, Git, Node\.js 22\.19\+.*isolated sandbox/)
  assert.equal(await page.locator("#attach a[href='/docs/about/untrusted']").count(), 1)
  const copyCommand = page.getByRole("button", { name: "Copy command" })
  const initialHeight = await page.locator(".manual-start").evaluate(el => el.clientHeight)
  await copyCommand.focus()
  await page.keyboard.press("Enter")
  await page.locator(".manual-start .command button[data-done]").waitFor()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), release.command)
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error("denied") } })
  await copyCommand.click()
  await page.getByText("Command selected. Use your device’s Copy action.").waitFor()
  assert.equal(await copyCommand.getAttribute("title"), "Copy command")
  assert.equal(await copyCommand.getAttribute("data-done"), null)
  assert.equal(await page.locator(".manual-start").evaluate(el => el.clientHeight), initialHeight)
  await page.evaluate(() => { delete navigator.clipboard.writeText })

  // Copy agent instructions, with its preview.
  const preview = page.locator("#prompt-benchmark")
  const toggle = page.locator("#benchmark summary")
  assert.equal(await cta.locator(".agents img").count(), 4)
  assert.deepEqual(await page.locator("#benchmark button [aria-live], #benchmark a").allTextContents(), ["Copy agent instructions", "Quickstart"])
  assert.equal(await page.getByRole("link", { name: "Quickstart", exact: true }).getAttribute("href"), "/docs/getting-started/quickstart")
  await cta.hover()
  assert.ok(await toggle.isVisible())
  assert.match(await toggle.innerText(), /“ Onboard me onto Smithers CI/)
  await cta.focus()
  await page.keyboard.press("Tab")
  assert.ok(await toggle.evaluate(el => el === document.activeElement))
  assert.equal(await preview.isVisible(), false)
  await page.keyboard.press("Enter")
  assert.equal(await preview.isVisible(), true)
  await page.keyboard.press("Escape")
  assert.equal(await preview.isVisible(), false)
  assert.ok(await toggle.evaluate(el => el === document.activeElement))
  const instructions = await preview.textContent()
  assert.equal(instructions, indexes(pages)["prompt.md"])
  assert.equal(await page.locator(".prompt").count(), 1)
  for (const part of ["supports `attach`", "Never report a speculative or unrun status as a verified pass",
    "Leave repository files and GitHub settings unchanged", "\"$launcher\" \"$cli\" attach", "If `attach` is not listed, continue",
    "trust this repository", "stop before cloning, setup, or execution", "If tests require secrets",
    "Never substitute offline tests", "trusted branch", "Linux", "bubblewrap", "macOS", "https://ci.smithers.sh/llms.txt",
    "spec=" + pinned, 'npm view "$spec" version engines.node bin.smithers-ci --json', "Keep my checkout untouched", "mismatches", "Only with my explicit approval",
    "https://bugs.smithers.sh/api/bugs", "omit code, file paths, logs, identifiers, and secrets", "no speedup ratio"]) {
    assert.ok(instructions.includes(part), part)
  }
  // Attach is decided after the pinned install and before any replay work.
  assert.ok(instructions.indexOf('"$launcher" "$cli" --version') < instructions.indexOf('"$launcher" "$cli" attach'))
  assert.ok(instructions.indexOf('"$launcher" "$cli" attach') < instructions.indexOf("apply --check --json"))
  assert.doesNotMatch(instructions, /Node(?:\.js)? (?:v?\d+)/i)
  assert.deepEqual(packageSpecs(instructions), [pinned, "smithers-ci@$preview"])
  assert.equal(instructions.split(': "${tool:?missing tool directory}" "${preview:?missing preview}"').length, 3)
  assert.ok(instructions.includes('"$launcher" "$cli" inventory --json'))
  assert.ok(instructions.includes('"$launcher" "$cli" --commits 10 --json'))
  assert.match(instructions, /firstRun\.baselineMs.*replayElapsedMs.*baselineWallMs.*normalWallMs/)
  assert.match(instructions, /flaky: 0.*mismatches: 0/)

  // The walkthrough: native radios, one visible scenario, fragment persistence and Back.
  const walkthrough = page.locator("#walkthrough")
  const choices = walkthrough.getByRole("group", { name: "Choose a scenario" })
  const visible = () => walkthrough.locator(".scenario:visible").evaluateAll(list => list.map(section => section.dataset.scenario))
  assert.deepEqual(await choices.getByRole("radio").evaluateAll(inputs => inputs.map(input => input.value)), ["leapfrog", "guard", "queue", "cache"])
  assert.deepEqual(await visible(), ["leapfrog"])
  assert.match(await walkthrough.locator(".tag").innerText(), /Illustrative examples/)
  await choices.getByRole("radio", { name: "Normal leapfrog" }).focus()
  await page.keyboard.press("ArrowRight")
  assert.equal(await choices.getByRole("radio", { name: "Guard trap and repair" }).isChecked(), true)
  assert.equal(new URL(page.url()).hash, "#scenario-guard")
  assert.deepEqual(await visible(), ["guard"])
  const guard = walkthrough.getByRole("region", { name: "2 · Guard trap and repair" })
  assert.deepEqual((await guard.locator(".steps strong").allTextContents()).filter(text => /originally UNRUN/.test(text)),
    ["□Probe pass (originally UNRUN)", "✕Probe fail (originally UNRUN)"])
  assert.match(await guard.innerText(), /HEAD locked · repairing.*removes #42 and rebases #43 and #44.*never force-pushed/s)
  await choices.getByRole("radio", { name: "Cache triage" }).click()
  assert.equal(new URL(page.url()).hash, "#scenario-cache")
  assert.match(await walkthrough.locator(".scenario:visible").innerText(), /Catastrophic · cannot be silenced/)
  await page.goto(origin + "/#scenario-queue")
  assert.deepEqual(await visible(), ["queue"])
  assert.equal(await choices.getByRole("radio", { name: "Ultra-Fast queue" }).isChecked(), true)
  assert.deepEqual(await walkthrough.locator(".scenario:visible li.unrun strong").allTextContents(), ["□UNRUN · Ultra-Fast Mode"])
  assert.match(await walkthrough.locator(".scenario:visible").innerText(), /never cached or marked passed/)
  await page.reload()
  assert.deepEqual(await visible(), ["queue"])
  assert.deepEqual(await page.locator("#heads h3").allTextContents(), ["○Unsafe head", "●Safe head", "↗GitHub main"])
  assert.match(await page.locator("#heads .primitive").innerText(), /bisect → lock HEAD → reorg \+ rebase/)
  assert.deepEqual(await page.locator(".compare thead th").allInnerTexts(), ["", "Usual CI", "Smithers CI"])
  assert.equal(await page.locator(".compare a").getAttribute("href"), "/docs/about/benchmarks")
  assert.deepEqual(await page.locator(".knobs dt").allInnerTexts(), ["Confidence 99%", "CI budget 60 runner-min/day"])
  const agentView = page.getByRole("group", { name: "Give your coding agent the same view" })
  assert.deepEqual(await agentView.locator(".agent-chip").evaluateAll(chips => chips.map(chip => [chip.title, chip.querySelector("img").naturalWidth > 0])),
    [["Claude Code", true], ["Codex", true], ["Cursor", true], ["Gemini CLI", true]])
  const tools = page.getByRole("region", { name: "Build and test tools", exact: true })
  const toolLinks = await tools.getByRole("link").evaluateAll(links => links.map(link => [link.getAttribute("href"), link.getAttribute("aria-label")]))
  const guideHeadings = [...pages.get("docs/reference/tools.html").matchAll(/<h3 id="([^"]+)">([^<]+)<\/h3>/g)]
  assert.deepEqual(toolLinks.sort(), guideHeadings.filter(([, id]) => !["claude-code", "codex"].includes(id))
    .map(([, id, name]) => ["/docs/reference/tools#" + id, name]).sort())
  assert.equal(await page.getByRole("group", { name: "Planned ecosystems" }).getByRole("img").count(), 6)

  for (const width of [320, 390, 560, 600, 768, 900, 1024, 1440]) {
    await page.setViewportSize({ width, height: 860 })
    await page.evaluate(() => document.fonts.ready)
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, "Overflow at " + width)
      assert.ok(await page.locator("header").evaluate(header =>
        [...header.querySelectorAll("a")].filter(link => link.offsetParent).every(link => {
          const range = document.createRange()
          range.selectNodeContents(link.lastChild)
          return range.getClientRects().length <= 1 && link.scrollWidth <= link.clientWidth
        })
      ), "Navigation overflows at " + width)
      assert.ok(await page.locator("header .site-nav a[href='/invite']").isVisible(), "Request access at " + width)
      assert.ok(await page.locator("header .site-nav a[href='/docs']").isVisible(), "Docs at " + width)
      assert.ok(await page.locator(".chain").evaluate(figure => {
        const positions = figure.querySelector(".positions").getBoundingClientRect()
        return positions.bottom <= figure.querySelector(".revisions").getBoundingClientRect().top
      }), "Three positions above the chain at " + width)
      assert.ok(await page.evaluate(() => [...document.querySelectorAll(".manual-start code, .steps li, .chain li, .three li, button, .action")]
        .every(el => el.scrollWidth <= el.clientWidth + 1)), "Content overflows at " + width)
      for (const selector of [".hero-actions .action", "#walkthrough .option span", "#benchmark button.action", "#benchmark a.action"]) {
        assert.ok(await page.locator(selector).evaluateAll(targets => targets.every(el => el.getBoundingClientRect().height >= 44)), selector + " at " + width)
      }
    }
  }
  await page.emulateMedia({ reducedMotion: "reduce" })
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0)
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await cta.focus()
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "Copied", exact: true }).waitFor({ timeout: 2000 })
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), instructions)
  assert.match(await toggle.innerText(), /Paste into your coding agent/)
  const report = JSON.parse(await readFile(new URL("../benchmarks/results/2026-12-15/report.json", import.meta.url)))
  const benchmarkPage = await browser.newPage()
  benchmarkPage.on("pageerror", error => errors.push(error.message))
  await benchmarkPage.goto(origin + "/docs/about/benchmarks")
  const trace = benchmarkPage.locator(".instrument")
  assert.equal(await trace.locator("legend").evaluate(el => getComputedStyle(el).position), "absolute")
  assert.equal(await trace.getByRole("radio", { name: "Reuse work" }).isChecked(), true)
  assert.equal(await trace.locator(".display.reuse").isVisible(), true)
  assert.equal(await page.getByRole("link", { name: "Launch", exact: true }).getAttribute("href"), "/blog/launch")
  await trace.getByRole("radio", { name: "Fail fast" }).check()
  assert.deepEqual(await trace.locator(".schedule-name span").allTextContents(), ["× Failed at 4:19", "× Failed at 2:06"])
  const ids = n => trace.locator(".schedule").nth(n).locator(".job").evaluateAll(blocks =>
    blocks.map(b => [b.dataset.check, b.style.width, b.className]).sort())
  assert.equal((await ids(0)).length, 9)
  assert.deepEqual(await ids(0), await ids(1))
  await trace.locator(".job").first().focus()
  assert.equal(await trace.locator(".selected").count(), 2)
  await trace.getByRole("radio", { name: "Will it pass?" }).check()
  assert.match(await trace.locator(".confidence h2").innerText(), /likely to pass/i)
  assert.equal(await trace.locator(".clean:visible").count(), 339)
  assert.equal(await trace.locator(".late:visible").count(), 3)
  const story = await trace.locator(".confidence").innerText()
  for (const phrase of ["still running", "342 simulated runs", "339 passed", "3 failed later", "99.1%"]) assert.ok(story.includes(phrase), story)
  await trace.getByRole("radio", { name: "Reuse work" }).check()
  assert.deepEqual(await trace.locator(".timing-lane b").allTextContents(), ["2,883 ms", "230 ms"])
  for (const [selector, target] of [
    [".reuse a", "/docs/about/benchmarks#warm-local-checks-on-whatsabi"],
    [".confidence a", "/docs/predictive-benchmark#early-confidence"],
    [".failure a", "/docs/about/benchmarks#fail-fast"]
  ]) assert.equal(await trace.locator(selector).getAttribute("href"), target)
  for (const width of [320, 390, 701, 1024, 1440]) {
    await benchmarkPage.setViewportSize({ width, height: 860 })
    for (const colorScheme of ["light", "dark"]) {
      await benchmarkPage.emulateMedia({ colorScheme })
      const chartHeight = (await trace.boundingBox()).height
      for (const name of ["Fail fast", "Will it pass?", "Reuse work"]) {
        await trace.getByRole("radio", { name }).check()
        assert.equal((await trace.boundingBox()).height, chartHeight)
        assert.equal(await benchmarkPage.evaluate(() => document.documentElement.scrollWidth), width)
      }
    }
  }
  await page.setViewportSize({ width: 320, height: 860 })
  for (const path of pages.keys()) {
    if (path === "index.html" || !path.endsWith(".html")) continue
    await page.goto(origin + "/" + path.slice(0, -5))
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, path)
    assert.ok(await page.locator("header .product-symbol").evaluate(svg =>
      getComputedStyle(svg).filter === "none" && svg.clientWidth === 34 && svg.clientHeight === 34
    ), path)
    assert.ok(await page.locator("header > a, header > nav > a, footer > a").evaluateAll(links =>
      links.every(link => link.clientHeight >= 44 && link.scrollWidth <= link.clientWidth)
    ), path)
    if (path === "playground.html" || path === "contact.html" || path === "invite.html") continue
    const mobile = page.locator(".jump")
    await mobile.locator("summary").click()
    assert.ok(await mobile.locator("a").first().isVisible(), path)
    assert.deepEqual(await mobile.locator("a").allTextContents(), await page.locator(".outline a:not(.back)").allTextContents())
    assert.deepEqual(await page.locator(".docs h2[id]").evaluateAll(nodes =>
      nodes.filter(node => !document.querySelector('.jump a[href="#' + node.id + '"]')).map(node => node.id)), [], path)
    if (path === "docs.html" || path === "docs/getting-started/quickstart.html") {
      await page.getByRole("button", { name: "Copy benchmark prompt" }).click()
      await page.getByText("Copied", { exact: true }).waitFor({ timeout: 2000 })
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await page.locator("#prompt-benchmark").textContent())
    }
  }
  await page.goto(origin + "/docs/about/benchmarks")
  await page.getByRole("link", { name: "Preview a T3 Code merge" }).click()
  assert.equal(page.url(), origin + "/docs/getting-started/affected#preview-a-t3-code-merge")
  assert.ok(await page.locator(".docs a[href$='/54368285fff1dd2291f80437d971ece7ebb76b8e']").isVisible())
  const dryRun = await page.locator("#prompt-t3code").textContent()
  await page.getByRole("button", { name: "Copy T3 dry-run prompt" }).press("Enter")
  await page.getByText("Copied", { exact: true }).waitFor({ timeout: 2000 })
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), dryRun)
  assert.equal(await page.locator("#prompt-pnpm").textContent(),
    "Use $smithers-ci to set up incremental checks in this trusted pnpm workspace. Read https://raw.githubusercontent.com/smithersai/smithers/main/.agents/skills/smithers-ci/SKILL.md with curl, follow the pnpm section once and report its summary.")
  assert.ok(await page.getByRole("button", { name: "Copy prompt", exact: true }).isVisible())
  await page.goto(origin + "/docs/getting-started/quickstart")
  assert.equal(await page.locator(".prompt").count(), 9)
  assert.match(await page.locator("#prompt-setup").textContent(), /Check this version supports smithers-ci check/)
  const liveCheck = page.locator("#report-a-live-check-on-github + p")
  assert.ok(await liveCheck.isVisible())
  assert.match(await liveCheck.innerText(), /version of Smithers CI that supports smithers-ci check/)
  assert.equal(await liveCheck.getByText("pnpm exec smithers-ci check --help", { exact: true }).count(), 1)
  assert.match(await page.locator("#prompt-predict").textContent(), /Keep all required checks enabled/)
  await page.locator(".docs details:has(#prompt-worktree) summary").click()
  assert.equal(await page.locator(".prompt button:visible").count(), 2)
  assert.equal(await page.locator(".measurement, .outcome").count(), 0)
  await page.goto(origin + "/manual")
  await copyCommand.click()
  await page.getByText("Command selected. Use your device’s Copy action.").waitFor()
  assert.equal(await page.evaluate(() => window.getSelection().toString()), release.command)
  await cta.click()
  await page.getByText("Selected · copy manually").waitFor({ timeout: 2000 })
  assert.equal(await page.evaluate(() => window.getSelection().toString()), (await page.locator("#prompt-benchmark").innerText()).trimEnd())
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])

  // Without JavaScript every control is native: no copy buttons, working radios and links.
  const plain = await browser.newPage({ javaScriptEnabled: false })
  await plain.goto(origin)
  assert.equal(await plain.locator("button:visible").count(), 0)
  assert.equal(await plain.locator("#attach .manual-start code").textContent(), release.command)
  assert.deepEqual(await plain.locator("#walkthrough .scenario:visible").evaluateAll(list => list.map(s => s.dataset.scenario)), ["leapfrog"])
  for (const [name, id] of [["Guard trap and repair", "guard"], ["Ultra-Fast queue", "queue"], ["Cache triage", "cache"]]) {
    await plain.getByRole("radio", { name }).check()
    assert.deepEqual(await plain.locator("#walkthrough .scenario:visible").evaluateAll(list => list.map(s => s.dataset.scenario)), [id])
  }
  await plain.getByRole("link", { name: "Watch a queue recover" }).click()
  assert.ok(plain.url().endsWith("#walkthrough"))
  await plain.locator("#benchmark summary").click()
  assert.equal(await plain.locator("#prompt-benchmark").isVisible(), true)
  // Without styles the walkthrough is four ordered lists in reading order.
  const unstyled = await browser.newPage({ javaScriptEnabled: false })
  await unstyled.setContent(pages.get("index.html").replace(/<style>[^]*?<\/style>/, ""))
  assert.equal(await unstyled.locator("#walkthrough ol.steps:visible").count(), 4)
  await unstyled.close()
  await plain.goto(origin + "/docs/about/benchmarks#fail-fast")
  await plain.getByRole("radio", { name: "Will it pass?" }).check()
  assert.equal(await plain.locator(".samples").isVisible(), true)
  await plain.locator(".samples").click()
  assert.ok(plain.url().endsWith("/docs/predictive-benchmark#early-confidence"))
  await plain.goto(origin + "/docs/about/benchmarks")
  await plain.locator(".instrument .reuse .timing-bars").click()
  assert.ok(plain.url().endsWith("/docs/about/benchmarks#warm-local-checks-on-whatsabi"))
  await plain.goto(origin + "/docs/about/benchmarks")
  await plain.getByRole("radio", { name: "Fail fast" }).check()
  await plain.locator(".failure a").click()
  assert.ok(plain.url().endsWith("/docs/about/benchmarks#fail-fast"))
  assert.equal(await plain.locator("#reuse-work a").first().getAttribute("href"), "#warm-local-checks-on-whatsabi")
  const charts = plain.locator(".worker-result:visible")
  const validate = async (workers, numbers, deltas) => {
    assert.equal(await plain.locator(".choice input:checked").inputValue(), String(workers))
    assert.deepEqual(await charts.locator(".timing-lane b").allTextContents(), numbers)
    assert.deepEqual(await charts.locator(".difference").allTextContents(), deltas)
    assert.ok(await charts.evaluate(node => [...node.querySelectorAll(".timing-lane")].every(row => {
      const [mins, secs] = row.querySelector("b").textContent.match(/\d+/g).map(Number)
      const pair = row.parentElement.querySelectorAll("b")
      const scale = Math.max(...[...pair].map(b => {
        const [m, s] = b.textContent.match(/\d+/g).map(Number)
        return 60 * m + s
      }))
      const observed = row.querySelector(".timing-bar").getBoundingClientRect().width
      const expected = row.querySelector(".timing-rail").getBoundingClientRect().width * (60 * mins + secs) / scale
      return Math.abs(observed - expected) < 1
    })))
  }
  await validate(4, ["3m 47s", "1m 49s", "24m 00s", "23m 32s"], ["1m 58s sooner", "28s sooner"])
  const repository = plain.getByRole("combobox", { name: "Repository" })
  const mean = plain.locator(".mean-result:visible")
  assert.deepEqual(await repository.locator("option").allTextContents(),
    ["All 18 repositories", ...report.repos.map(row => row.repo)])
  assert.equal(await mean.locator(".difference").innerText(), "21.6% sooner")
  for (const { repo, sampleCounts } of report.repos) {
    await repository.selectOption({ label: repo })
    assert.equal(await charts.count(), 0)
    const selected = plain.locator(".repository-result:visible")
    assert.ok((await selected.innerText()).includes(sampleCounts.evaluatedRuns + " changes"))
    if (!sampleCounts.attributedRegressionChanges) {
      assert.match(await selected.innerText(), /No new failures/)
      assert.equal(await mean.count(), 0)
    } else {
      assert.equal(await mean.locator(".timing-bar").count(), 2)
    }
  }
  await repository.selectOption({ label: "Effect-TS/effect" })
  assert.equal(await mean.locator(".slower .difference").innerText(), "286.2% later")
  await repository.selectOption({ label: "evmts/tevm" })
  assert.equal(await mean.locator(".difference").innerText(), "No change")
  await repository.selectOption({ label: "smithersai/smithers" })
  assert.match(await mean.innerText(), /1 sooner · 7 tied · 0 later/)
  await plain.getByRole("radio", { name: "16 workers" }).check()
  assert.match(await mean.innerText(), /0 sooner · 8 tied · 0 later/)
  await repository.selectOption("all")
  await plain.getByRole("radio", { name: "4 workers" }).check()
  await plain.getByRole("radio", { name: "4 workers" }).focus()
  await plain.keyboard.press("ArrowRight")
  await validate(16, ["2m 06s", "1m 31s", "23m 32s", "23m 32s"], ["35s sooner", "Under 1s later"])
  await plain.getByRole("radio", { name: "1 worker", exact: true }).click()
  await validate(1, ["13m 41s", "8m 24s", "123m 30s", "92m 40s"], ["5m 17s sooner", "30m 50s sooner"])
  await plain.getByText("Speedup and uncertainty", { exact: true }).click()
  assert.match(await plain.locator(".estimates:visible").innerText(), /1\.63×/)
  await plain.getByText("What if we skipped checks?", { exact: true }).click()
  const trade = plain.locator(".tradeoff")
  assert.match(await trade.innerText(), /Missed 1 of 90/)
  assert.match(await trade.innerText(), /17.75% less compute/)
  assert.equal(await trade.locator(".found").count(), 89)
  assert.equal(await trade.locator(".missed").count(), 1)
  for (const width of [320, 390, 701, 820, 1024]) {
    await plain.setViewportSize({ width, height: 800 })
    assert.equal(await plain.evaluate(() => document.documentElement.scrollWidth), width)
    assert.ok(await charts.evaluate(node => [...node.querySelectorAll(".timing-bars, .difference")].every(
      el => el.scrollWidth <= el.clientWidth
    )))
  }
})

test("a second build retires removed pages and the old price card but preserves unrelated files", async t => {
  const out = await mkdtemp(join(tmpdir(), "ci-rebuild-"))
  t.after(() => rm(out, { recursive: true, force: true }))
  const pages = await build()
  const old = "docs/strategies/retired.html"
  writeSite(out, new Map([...pages, [old, pages.get("docs.html")]]))
  const card = join(out, "blog/media/cloud-cap.png")
  const other = join(out, "blog/media/local.png")
  await writeFile(card, "retired price card")
  await writeFile(other, "unrelated image")
  await writeFile(join(out, "notes.html"), "local notes")
  assert.equal(await readFile(join(out, old), "utf8"), pages.get("docs.html"))
  writeSite(out, pages)
  assert.ok((await readFile(join(out, "_redirects"), "utf8")).includes("/docs/reference/typescript-tools /docs/reference/tools 301"))
  await assert.rejects(readFile(join(out, old)), { code: "ENOENT" })
  await assert.rejects(readFile(card), { code: "ENOENT" })
  assert.equal(await readFile(other, "utf8"), "unrelated image")
  assert.equal(await readFile(join(out, "notes.html"), "utf8"), "local notes")
  assert.equal(await readFile(join(out, "docs.html"), "utf8"), pages.get("docs.html"))
})
