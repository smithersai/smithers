/**
 * PRD P37 `privacy`: traffic before consent, with DNT/GPC, and on opt-in across contact, invitation, voluntary
 * measurement and redacted diagnostics. Every site case runs the real `apps/ci-site` Worker and its SQLite
 * `FunnelStore` Durable Object in local workerd (Miniflare), as `apps/ci-site/funnel.eval.mjs` does. The only
 * substitute is `FaultyStore`: a faulty implementation of the injected `FUNNEL_DB` binding for the outage case.
 */
import { build } from "esbuild"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { saveLocalRunReport } from "../../src/cli/Saved.ts"

// Captured before any case stubs the global for the browser script.
const http = globalThis.fetch.bind(globalThis)
const root = fileURLToPath(new URL("../../../../", import.meta.url))
const siteDir = join(root, "apps", "ci-site")
const instant = "2026-12-18T12:00:00.000Z"
const day = instant.slice(0, 10)

interface Kv {
  list(): Promise<{ keys: Array<{ name: string }> }>
  get(key: string): Promise<string | null>
}
interface Workerd {
  readonly ready: Promise<URL>
  dispose(): Promise<void>
  getKVNamespace(name: string): Promise<Kv>
}
// The same workerd runtime the ci-site evals use.
const { Miniflare } = createRequire(join(root, "apps", "sh", "package.json"))("miniflare") as {
  Miniflare: new(options: object) => Workerd
}

interface Site {
  readonly origin: string
  readonly worker: Workerd
}
interface Measurement {
  readonly summary: { visitors: number; stages: Record<string, { visitors: number; events: number }> }
  readonly journey: { status: string; counts?: Record<string, number> }
}

// Adversarial private data a visitor, a contact form or a hosted repository could carry.
const email = "maintainer.p37@private-corp.example"
const ownerName = "acme-private/payments-core"
const remote = "https://github.com/" + ownerName
const sshRemote = "git@github.com:" + ownerName + ".git"
const source = "export const ledgerKey = computeLedger(accounts) // P37 source marker"
const prompt = "PRIVATE PROMPT: rewrite the billing reconciler quietly"
const revision40 = "4f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39"
const revision32 = "9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e"
const revision64 = "c0ffee00".repeat(8)
const privateValues = [email, ownerName, remote, sshRemote, source, prompt, revision40, revision32, revision64]

// A stub that rejects every call: the measurement store is down.
const entry = `
import { DurableObject } from "cloudflare:workers"
import site from "./worker.ts"
import { funnelSummary, journeyReport } from "./funnel.ts"
export { FunnelStore } from "./funnel-store.ts"
const outage = () => Promise.reject(new Error("measurement store unavailable"))
export class FaultyStore extends DurableObject {
  failure() { return outage() }
  failures() { return outage() }
  participate() { return outage() }
  totals() { return outage() }
  record() { return outage() }
  summary() { return outage() }
}
export default {
  async fetch(request, env, context) {
    // Fixture-only private read of the daily counts and the opt-in report.
    if (new URL(request.url).pathname === "/__measurement") {
      const today = new Date().toISOString().slice(0, 10)
      try {
        return Response.json({ summary: await funnelSummary(env, today), journey: await journeyReport(env, today) })
      } catch {
        return new Response(null, { status: 503 })
      }
    }
    return site.fetch(request, env, context)
  }
}`

let script = ""
beforeAll(async () => {
  const bundle = await build({
    // One fixed UTC day for the Worker, the store and the browser script, even in a midnight run.
    define: { Date: "FixtureDate" },
    banner: {
      js: `class FixtureDate extends Date {
  static now() { return ${Date.parse(instant)} }
  constructor(...args) { super(...(args.length === 0 ? [FixtureDate.now()] : args)) }
}`
    },
    bundle: true,
    write: false,
    format: "esm",
    external: ["cloudflare:*"],
    stdin: { resolveDir: siteDir, contents: entry, loader: "js" }
  })
  script = bundle.outputFiles[0]!.text
}, 30_000)

const running: Array<Workerd> = []
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await Promise.all(running.splice(0).map((worker) => worker.dispose()))
})

const scratch: Array<string> = []
afterAll(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const start = async (options: { faulty?: boolean; preview?: boolean } = {}): Promise<Site> => {
  const name = "ci-site-p37"
  const worker = new Miniflare({
    workers: [{
      config: {
        name,
        compatibilityDate: "2026-10-01",
        manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: script } } },
        env: {
          ...(options.preview === false ? {} : { CI_VOLUNTARY_RUNS: { type: "text", value: "enabled" } }),
          FUNNEL_DB: {
            type: "durable-object",
            worker: name,
            exportName: options.faulty === true ? "FaultyStore" : "FunnelStore"
          },
          FUNNEL_LIMIT: { type: "rate-limit", namespace: "31037", simple: { limit: 1000, period: 60 } },
          INQUIRY_LIMIT: { type: "rate-limit", namespace: "31038", simple: { limit: 1000, period: 60 } },
          INQUIRIES: { type: "kv", id: "p37-inquiries" }
        },
        exports: {
          FunnelStore: { type: "durable-object", storage: "sqlite" },
          FaultyStore: { type: "durable-object", storage: "sqlite" }
        }
      }
    }]
  })
  running.push(worker)
  const { origin } = await worker.ready
  return { origin, worker }
}

const send = (site: Site, body: unknown, headers: Record<string, string> = {}) =>
  http(site.origin + "/api/funnel", {
    method: "POST",
    headers: { Origin: site.origin, "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body)
  })

const measure = async (site: Site): Promise<{ status: number; text: string }> => {
  const response = await http(site.origin + "/__measurement")
  return { status: response.status, text: await response.text() }
}

const measurement = async (site: Site): Promise<Measurement> => {
  const { status, text } = await measure(site)
  expect(status).toBe(200)
  return JSON.parse(text) as Measurement
}

const journey = (visitor: string, stage: string) => ({ visitor, day, consent: true, stage })

const form = (site: Site, path: string, fields: Record<string, string>, json = true) =>
  http(site.origin + path, {
    method: "POST",
    headers: { Origin: site.origin, ...(json ? { Accept: "application/json" } : {}) },
    body: new URLSearchParams(fields)
  })

const emailShape = /[^\s"@]+@[^\s"@]+\.[a-z]{2,}/i
const hexRevision = /[0-9a-f]{32,}/i
const visitorShape = /[0-9a-f]{8}-[0-9a-f]{4}-/i

// What public measurement may never hold.
const expectNoPrivateData = (text: string, visitors: ReadonlyArray<string> = []) => {
  for (const value of [...privateValues, ...visitors]) expect(text).not.toContain(value)
  expect(text).not.toMatch(emailShape)
  expect(text).not.toMatch(hexRevision)
  expect(text).not.toMatch(visitorShape)
  expect(text).not.toMatch(/github\.com/i)
}

/** A host element for the browser script: only the members `mountJourney` uses. */
class HostElement {
  textContent = ""
  hidden = false
  disabled = false
  type = ""
  role = ""
  onclick: (() => unknown) | null = null
  readonly children: Array<HostElement> = []
  readonly tag: string
  constructor(tag: string) {
    this.tag = tag
  }
  append(...nodes: Array<HostElement>) {
    this.children.push(...nodes)
  }
}

class HostStorage {
  private readonly items = new Map<string, string>()
  get length() {
    return this.items.size
  }
  getItem(key: string) {
    return this.items.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.items.set(key, String(value))
  }
  removeItem(key: string) {
    this.items.delete(key)
  }
}

interface Preferences {
  doNotTrack: string | null
  globalPrivacyControl: boolean
}

/**
 * Load `apps/ci-site/journey-preview.js` into a browser-shaped global scope whose `fetch` goes to the real Worker,
 * with the Origin, DNT and Sec-GPC headers a browser would send for these preferences.
 */
const browser = async (site: Site, preferences: Preferences) => {
  const sent: Array<Record<string, unknown>> = []
  const pending: Array<Promise<Response>> = []
  const storage = new HostStorage()
  const page = new EventTarget()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(instant))
  vi.stubGlobal("navigator", preferences)
  vi.stubGlobal("window", page)
  vi.stubGlobal("document", Object.assign(new EventTarget(), { createElement: (tag: string) => new HostElement(tag) }))
  vi.stubGlobal("sessionStorage", storage)
  vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)) as Record<string, unknown>)
    const headers = new Headers(init.headers)
    headers.set("Origin", site.origin)
    if (preferences.doNotTrack === "1") headers.set("DNT", "1")
    if (preferences.globalPrivacyControl) headers.set("Sec-GPC", "1")
    const response = http(new URL(input, site.origin), { ...init, headers })
    pending.push(response)
    return response
  })
  const loaded: unknown = await import(pathToFileURL(join(siteDir, "journey-preview.js")).href)
  const { mountJourney } = loaded as { mountJourney: (container: HostElement) => void }
  const container = new HostElement("aside")
  mountJourney(container)
  const button = (label: string) => {
    const found = container.children.find((child) => child.tag === "button" && child.textContent === label)
    if (found === undefined) throw new Error("No button " + label)
    return found
  }
  const click = async (label: string) => {
    await button(label).onclick?.()
    await Promise.allSettled(pending)
  }
  const emit = async (...names: Array<string>) => {
    for (const name of names) page.dispatchEvent(new Event("smithers:" + name))
    await Promise.allSettled(pending)
  }
  const status = () => container.children[1]?.textContent
  return { container, sent, storage, button, click, emit, status }
}

describe("P37 privacy", () => {
  it("P37 DNT and GPC requests record nothing and set no identifier, while the same requests without them are recorded", async () => {
    const site = await start()
    const interest = crypto.randomUUID()
    const docs = crypto.randomUUID()
    const blocked = crypto.randomUUID()
    const events = [
      journey(interest, "interest"),
      { visitor: docs, stage: "docs" },
      { visitor: blocked, stage: "blocked", voluntary: true }
    ]
    for (const privacy of [{ DNT: "1" }, { "Sec-GPC": "1" }, { DNT: "1", "Sec-GPC": "1" }]) {
      for (const event of events) {
        const response = await send(site, event, privacy)
        expect(response.status).toBe(403)
        expect(response.headers.get("Set-Cookie")).toBeNull()
        expect(response.headers.get("Cache-Control")).toBe("no-store")
        expect(await response.text()).toBe("")
      }
    }
    const before = await measurement(site)
    expect(before.summary.visitors).toBe(0)
    expect(Object.values(before.summary.stages).every((count) => count.visitors === 0 && count.events === 0)).toBe(true)
    expect(before.journey.status).toBe("no-data")

    // The same events from a browser without those preferences are recorded, so the silence above is the preference.
    for (const event of events) {
      const response = await send(site, event)
      expect(response.status).toBe(204)
      expect(response.headers.get("Set-Cookie")).toBeNull()
    }
    const after = await measurement(site)
    expect(after.summary.visitors).toBe(2)
    expect(after.summary.stages["docs"]).toEqual({ visitors: 1, events: 1 })
    expect(after.summary.stages["blocked"]).toEqual({ visitors: 1, events: 1 })
    expect(after.journey.status).toBe("observed")
    expect(after.journey.counts?.["interest"]).toBe(1)
  })

  it("P37 opt-in journey and voluntary outcomes store nothing before explicit consent", async () => {
    const disabled = await start({ preview: false })
    const early = crypto.randomUUID()
    expect((await send(disabled, journey(early, "interest"))).status).toBe(400)
    expect((await measurement(disabled)).journey.status).toBe("disabled")

    const site = await start()
    const visitor = crypto.randomUUID()
    for (const consent of [undefined, false, "true", 1, null]) {
      expect((await send(site, { visitor, day, consent, stage: "interest" })).status).toBe(400)
    }
    // Consent for a later step without the opt-in step records nothing.
    expect((await send(site, journey(visitor, "local_success"))).status).toBe(409)
    expect((await send(site, journey(visitor, "copy"))).status).toBe(409)
    const outcome = crypto.randomUUID()
    for (const voluntary of [undefined, false, "true", 1]) {
      expect((await send(site, { visitor: outcome, stage: "blocked", voluntary })).status).toBe(400)
    }
    const before = await measurement(site)
    expect(before.summary.visitors).toBe(0)
    expect(before.journey.status).toBe("no-data")

    expect((await send(site, journey(visitor, "interest"))).status).toBe(204)
    expect((await send(site, journey(visitor, "local_success"))).status).toBe(204)
    expect((await send(site, { visitor: outcome, stage: "blocked", voluntary: true })).status).toBe(204)
    const after = await measurement(site)
    expect(after.journey.status).toBe("observed")
    expect(after.journey.counts?.["interest"]).toBe(1)
    expect(after.journey.counts?.["local_success"]).toBe(1)
    expect(after.summary.stages["blocked"]).toEqual({ visitors: 1, events: 1 })
  })

  it("P37 public site pages ship no measurement script, beacon, cookie or third-party tracker", async () => {
    const loaded: unknown = await import(
      pathToFileURL(join(root, "packages", "ci", "scripts", "site", "build.mjs")).href
    )
    const { build: render } = loaded as { build: () => Promise<Map<string, string>> }
    const pages = await render()
    expect(pages.size).toBeGreaterThanOrEqual(20)
    const contact = pages.get("contact.html") ?? ""
    const invite = pages.get("invite.html") ?? ""
    // The scanned pages are the real forms and scripts.
    expect(contact).toContain("action=\"/api/inquiries\"")
    expect(invite).toContain("action=\"/api/invitations\"")
    let scripts = 0
    for (const [name, html] of pages) {
      scripts += html.split("<script").length - 1
      for (
        const marker of [
          "/api/funnel",
          "sendBeacon",
          "mountJourney",
          "ci-voluntary-v1",
          "document.cookie",
          "googletagmanager",
          "google-analytics",
          "gtag(",
          "plausible.io",
          "posthog",
          "segment.com",
          "mixpanel",
          "hotjar"
        ]
      ) {
        expect(html.includes(marker), name + " holds " + marker).toBe(false)
      }
    }
    expect(scripts).toBeGreaterThan(0)
  }, 30_000)

  it("P37 the journey client honors doNotTrack and globalPrivacyControl and sends nothing before Start sharing", async () => {
    const site = await start()
    for (
      const preferences of [{ doNotTrack: "1", globalPrivacyControl: false }, {
        doNotTrack: null,
        globalPrivacyControl: true
      }]
    ) {
      const tab = await browser(site, preferences)
      expect(tab.container.children).toEqual([])
      await tab.emit("prompt_copy", "setup_copy", "invite_submit", "invite_receipt")
      expect(tab.sent).toEqual([])
      expect(tab.storage.length).toBe(0)
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }

    const preferences: Preferences = { doNotTrack: null, globalPrivacyControl: false }
    const tab = await browser(site, preferences)
    expect(tab.container.children.map((child) => child.textContent)).toContain("Start sharing")
    expect(tab.button("Start sharing").hidden).toBe(false)
    expect(tab.button("Stop sharing").hidden).toBe(true)
    // Copies, submissions and receipts before consent send nothing.
    await tab.emit("prompt_copy", "benchmark_copy", "invite_submit", "invite_receipt")
    expect(tab.sent).toEqual([])
    expect(tab.storage.length).toBe(0)
    expect((await measurement(site)).journey.status).toBe("no-data")

    await tab.click("Start sharing")
    expect(tab.status()).toBe("Sharing is on.")
    expect(tab.storage.length).toBe(1)
    await tab.emit("prompt_copy")
    expect(tab.sent.map((event) => event["stage"])).toEqual(["interest", "copy"])
    for (const event of tab.sent) {
      expect(Object.keys(event).sort()).toEqual(["consent", "day", "stage", "visitor"])
      expect(event["consent"]).toBe(true)
    }

    // Turning on GPC mid-session ends sharing: the session is dropped and nothing more is sent.
    preferences.globalPrivacyControl = true
    await tab.emit("prompt_copy", "invite_submit")
    await tab.click("My local run succeeded")
    expect(tab.sent).toHaveLength(2)
    expect(tab.storage.length).toBe(0)
    vi.unstubAllGlobals()
    vi.useRealTimers()
    const report = await measurement(site)
    expect(report.journey.status).toBe("observed")
    expect(report.journey.counts?.["interest"]).toBe(1)
    expect(report.journey.counts?.["copy"]).toBe(1)
    expect(report.journey.counts?.["local_success"]).toBe(0)
    expect(report.journey.counts?.["waitlist_submit"]).toBe(0)
  })

  it("P37 public measurement never holds source, repository identity, email, private prompt or revision", async () => {
    const site = await start()
    const visitor = crypto.randomUUID()
    const smuggled = { email, repository: remote, remote: sshRemote, source, prompt, revision: revision40 }
    const attempts: Array<unknown> = []
    for (const [field, value] of Object.entries(smuggled)) {
      attempts.push(
        { ...journey(visitor, "interest"), [field]: value },
        { visitor, stage: "contact", [field]: value },
        { visitor, stage: "comparable", voluntary: true, [field]: value }
      )
    }
    for (const value of [revision40, revision32, revision64, email, ownerName]) {
      attempts.push({ visitor: value, stage: "docs" }, journey(value, "interest"))
    }
    for (const value of [prompt, remote, source, revision40]) {
      attempts.push({ visitor, stage: value }, journey(visitor, value))
    }
    for (const attempt of attempts) {
      const response = await send(site, attempt)
      expect([400, 413], JSON.stringify(attempt)).toContain(response.status)
      expect(await response.text()).toBe("")
    }
    const rejected = await measurement(site)
    expect(rejected.summary.visitors).toBe(0)
    expect(rejected.journey.status).toBe("no-data")

    // Contact and invitation carry private data into the private inbox only.
    const contact = await form(site, "/api/inquiries", {
      name: "Private Person",
      email,
      service: "consulting",
      message: [source, prompt, revision40, remote].join("\n"),
      submissionId: crypto.randomUUID()
    })
    expect(contact.status).toBe(201)
    expect(await contact.json()).toEqual({ received: true })
    const invitation = await form(site, "/api/invitations", { email, repository: remote })
    expect(invitation.status).toBe(201)
    const inbox = await site.worker.getKVNamespace("INQUIRIES")
    const { keys } = await inbox.list()
    expect(keys).toHaveLength(2)
    const stored = (await Promise.all(keys.map(({ name }) => inbox.get(name)))).join("\n")
    for (const value of [email, remote, source, prompt, revision40]) expect(stored).toContain(value)

    // Consenting measurement is recorded, and holds none of it.
    const passive = crypto.randomUUID()
    const outcome = crypto.randomUUID()
    for (const event of [journey(visitor, "interest"), journey(visitor, "copy"), journey(visitor, "waitlist_submit")]) {
      expect((await send(site, event)).status).toBe(204)
    }
    expect((await send(site, { visitor: passive, stage: "contact" })).status).toBe(204)
    expect((await send(site, { visitor: passive, stage: "invite_submit" })).status).toBe(204)
    expect((await send(site, { visitor: outcome, stage: "comparable", voluntary: true })).status).toBe(204)
    const { status, text } = await measure(site)
    expect(status).toBe(200)
    const report = JSON.parse(text) as Measurement
    expect(report.summary.visitors).toBe(2)
    expect(report.summary.stages["contact"]).toEqual({ visitors: 1, events: 1 })
    expect(report.summary.stages["comparable"]).toEqual({ visitors: 1, events: 1 })
    expect(report.journey.status).toBe("observed")
    expect(report.journey.counts?.["waitlist_submit"]).toBe(1)
    expectNoPrivateData(text, [visitor, passive, outcome])
  })

  it("P37 a measurement outage leaves contact and invitation delivery identical and never reports zeros", async () => {
    const healthy = await start()
    const faulty = await start({ faulty: true })
    const contact = {
      name: "Alex Li",
      email: "alex+ci@example.com",
      service: "embedded",
      message: "Cut our build time in half.",
      submissionId: "0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e"
    }
    const invite = {
      email: "alex+ci@example.com",
      repository: "https://github.com/smithersai/smithers",
      submissionId: "1f1e2d3c-4b5a-4968-8778-695a4b3c2d1e"
    }
    const deliver = async (site: Site) => {
      const results: Array<unknown> = []
      for (const json of [true, false]) {
        for (const [path, fields] of [["/api/inquiries", contact], ["/api/invitations", invite]] as const) {
          const response = await form(site, path, fields, json)
          results.push({
            status: response.status,
            type: response.headers.get("Content-Type"),
            body: await response.text()
          })
        }
      }
      // Measurement fails or succeeds on its own.
      const event = await send(site, { visitor: crypto.randomUUID(), stage: "contact" })
      const inbox = await site.worker.getKVNamespace("INQUIRIES")
      const { keys } = await inbox.list()
      const entries = await Promise.all(keys.map(async ({ name }) => {
        const value = JSON.parse((await inbox.get(name)) ?? "null") as Record<string, unknown>
        const { receivedAt, ...entry } = value
        expect(typeof receivedAt).toBe("string")
        return { name, entry }
      }))
      return { results, entries, event: { status: event.status, cache: event.headers.get("Cache-Control") } }
    }
    const up = await deliver(healthy)
    const down = await deliver(faulty)
    expect(up.results).toHaveLength(4)
    expect(up.results.every((result) => (result as { status: number }).status === 201)).toBe(true)
    expect(down.results).toEqual(up.results)
    expect(up.entries).toHaveLength(2)
    expect(down.entries).toEqual(up.entries)
    expect(up.event).toEqual({ status: 204, cache: "no-store" })
    // The failed store is an honest 503, never an accepted event or a zero count.
    expect(down.event).toEqual({ status: 503, cache: "no-store" })
    expect((await measure(faulty)).status).toBe(503)
    expect((await measurement(healthy)).summary.visitors).toBe(1)
    // Privacy preferences short-circuit before the store is reached.
    expect((await send(faulty, { visitor: crypto.randomUUID(), stage: "docs" }, { DNT: "1" })).status).toBe(403)

    // The browser opt-in sees the outage as unavailable and keeps no session.
    const tab = await browser(faulty, { doNotTrack: null, globalPrivacyControl: false })
    await tab.click("Start sharing")
    expect(tab.sent).toHaveLength(1)
    expect(tab.status()).toBe("Sharing unavailable.")
    expect(tab.storage.length).toBe(0)
    expect(tab.button("Start sharing").hidden).toBe(false)
    expect(tab.button("I started a local run").hidden).toBe(true)
  })

  it("P37 redacted CI diagnostics withhold credentials and stay in a private store outside the repository", () => {
    const base = mkdtempSync(join(tmpdir(), "p37-diagnostics-"))
    scratch.push(base)
    const repo = join(base, "repo")
    const home = join(base, "home")
    const state = join(base, "state")
    const gitEnv = {
      PATH: process.env["PATH"],
      HOME: home,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com"
    }
    const git = (...args: Array<string>) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", env: gitEnv }).trim()
    mkdirSync(repo, { recursive: true })
    mkdirSync(home, { recursive: true })
    git("init", "-q")
    writeFileSync(join(repo, "a.txt"), "a\n")
    git("add", ".")
    git("commit", "-qm", "initial")
    const head = git("rev-parse", "HEAD")

    const envSecret = "env-held-deploy-secret-7781"
    const credentials = {
      githubToken: "ghp_" + "A1b2C3d4E5".repeat(4).slice(0, 36),
      finePat: "github_pat_" + "11ABCDEFG0".repeat(3),
      openai: "sk-" + "p37secretkeyvalue".repeat(2),
      aws: "AKIA" + "ABCDEFGHIJKLMNOP",
      bearer: "eyJhbGciOiJIUzI1NiJ9.p37payload.signature",
      urlPassword: "s3cretPassw0rd",
      query: "querysecret123",
      inline: "inline-token-value",
      pem: "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC",
      envSecret
    }
    const diagnostic = [
      "\u001b[31mFAILED\u001b[0m //app:deploy",
      "token " + credentials.githubToken + " and " + credentials.finePat,
      "OPENAI=" + credentials.openai + " aws " + credentials.aws,
      "Authorization: Bearer " + credentials.bearer,
      "fetch https://ci-bot:" + credentials.urlPassword + "@github.com/acme/x.git",
      "GET https://api.example.com/v1?access_token=" + credentials.query + "&page=2",
      "-----BEGIN PRIVATE KEY-----\n" + credentials.pem + "\n-----END PRIVATE KEY-----",
      "deploy used " + envSecret
    ].join("\n")
    const env = { PATH: process.env["PATH"], HOME: home, XDG_STATE_HOME: state, DEPLOY_TOKEN: envSecret }
    const input = {
      runner: "smithers-ci" as const,
      command: "API_TOKEN=" + credentials.inline + " ./deploy --token " + credentials.githubToken,
      ok: false,
      startedAt: 1000,
      finishedAt: 1100,
      head,
      branch: "main",
      dirty: false,
      workspaceName: "workspace",
      targets: [{
        label: "//app:deploy",
        status: "failed" as const,
        durationMs: 100,
        exitCode: 1,
        error: diagnostic,
        fix: diagnostic
      }]
    }
    const id = saveLocalRunReport(repo, env, input)
    expect(id).toMatch(/^[a-f0-9]{32}$/)
    const runs = join(state, "smithers-ci", "runs")
    const [checkout] = readdirSync(runs)
    const runDir = join(runs, checkout!, id!)
    const text = ["plan.json", join("1", "report.json")].map((file) => readFileSync(join(runDir, file), "utf8")).join(
      "\n"
    )
    for (const [name, value] of Object.entries(credentials)) expect(text.includes(value), name).toBe(false)
    expect(text).not.toContain("\u001b")
    expect(text.split("[withheld]").length - 1).toBeGreaterThanOrEqual(Object.keys(credentials).length)
    const report = JSON.parse(readFileSync(join(runDir, "1", "report.json"), "utf8")) as {
      ok: boolean
      failures: Array<{ label: string; error: string }>
    }
    expect(report.ok).toBe(false)
    expect(report.failures[0]?.label).toBe("//app:deploy")
    expect(report.failures[0]?.error).toContain("FAILED //app:deploy")
    for (const dir of [join(state, "smithers-ci"), runs, join(runs, checkout!), runDir]) {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
    }

    // Nothing is written into the (possibly hosted) repository, even when asked to.
    expect(saveLocalRunReport(repo, { ...env, XDG_STATE_HOME: join(repo, ".state") }, input)).toBeUndefined()
    expect(existsSync(join(repo, ".state"))).toBe(false)
    expect(git("status", "--porcelain")).toBe("")
    // Opting out saves nothing.
    expect(saveLocalRunReport(repo, { ...env, SMITHERS_CI_SAVE_REPORT: "0" }, input)).toBeUndefined()
    expect(readdirSync(join(runs, checkout!))).toEqual([id])
  })
})
