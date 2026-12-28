/** `docs/guides/page-a-person-from-a-probe.md`, followed from top to bottom against a real loopback Telegram server. */
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { userInfo } from "node:os"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { atTerminal, eventually, makeProject, readPage } from "./support/guide.ts"

const guide = readPage("guides/page-a-person-from-a-probe.md")
const probe = guide.section("## Report from the probe")
const listing = guide.section("## List what is open")
const acknowledge = guide.section("## Acknowledge it")
const printed = JSON.parse(probe.blocks("json")[0]!)
const printedId: string = printed.delivered[0].alertId
/** The opening time inside an alert id. */
const openedAt = (id: string) => new Date(Number(id.split(":")[3])).toISOString()
const token = { SMITHERS_ALERT_TELEGRAM_TOKEN: "123456:SYNTHETIC_BOT_TOKEN" }

describe("page a person from a shell probe", () => {
  let server: Server
  let origin = ""
  let pages: Array<{ readonly chat_id?: string; readonly text: string }> = []
  let answer = 200
  const projects: Array<ReturnType<typeof makeProject>> = []

  beforeAll(async () => {
    server = createServer((request, response) => {
      let raw = ""
      request.setEncoding("utf8").on("data", (text: string) => (raw += text)).on("end", () => {
        pages.push(JSON.parse(raw))
        response.writeHead(answer, { "content-type": "application/json" })
        response.end(
          JSON.stringify(answer === 200 ? { ok: true, result: { message_id: pages.length } } : { ok: false })
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    for (const project of projects) project.remove()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  beforeEach(() => {
    pages = []
    answer = 200
  })

  /** The guide's project. Only the provider's origin differs, through the field the guide documents. */
  const project = (edit: (config: Record<string, any>) => void = () => {}) => {
    const made = makeProject()
    projects.push(made)
    const config = JSON.parse(guide.section("## Choose where pages go").blocks("json")[0]!)
    config.telegram.url = origin
    edit(config)
    made.write(".smithers/alerts.json", JSON.stringify(config))
    made.write("probe.sh", probe.blocks("bash")[0]!, 0o755)
    const behind = (minutes: number) => made.write("minutes-behind", `#!/bin/sh\necho ${minutes}\n`, 0o755)
    behind(979)
    return { ...made, behind }
  }
  const json = (ran: { readonly status: number | null; readonly stdout: string; readonly stderr: string }) => {
    expect(ran.status, ran.stderr).toBe(0)
    return JSON.parse(ran.stdout)
  }

  it("pages once, lists the alert, takes the acknowledgement and opens a new alert after a recovery", async () => {
    const { bash, behind, root } = project()
    // The printed id holds the printed time, so the example is one alert.
    expect(openedAt(printedId)).toBe(printed.delivered[0].since)

    const first = json(await bash("./probe.sh", token))
    const alertId: string = first.delivered[0].alertId
    const since = openedAt(alertId)
    expect(alertId).toMatch(/^alert:site:site-freshness:\d{13}:s\d+$/)
    expect(first).toEqual({ ...printed, delivered: [{ ...printed.delivered[0], alertId, since }] })
    expect(pages).toHaveLength(1)
    expect(pages[0]!.text.split("\n")).toContain(`Alert: ${alertId}`)

    const again = json(await bash("./probe.sh", token))
    expect(again).toMatchObject({ delivered: [], suppressed: [{ alertId }] })
    expect(pages).toHaveLength(1)

    const asPrinted = (text: string) =>
      text.replaceAll(printedId, alertId).replaceAll(printed.delivered[0].since, since)
    const list = async () => json(await bash(`${listing.blocks("bash")[0]!.trimEnd()} --json`))
    const document = await list()
    expect(await atTerminal(`${listing.blocks("bash")[0]!.trimEnd()} --root ${root}`)).toBe(
      asPrinted(listing.blocks("text")[0]!)
    )
    expect(document).toMatchObject({ runId: "site", alerts: [{ alertId, state: "delivered" }] })
    expect(Object.keys(document).sort()).toEqual(["alerts", "runId"])

    expect((await bash(asPrinted(acknowledge.blocks("bash")[0]!))).status).toBe(0)
    expect(await atTerminal(`${listing.blocks("bash")[0]!.trimEnd()} --root ${root}`)).toContain(
      `\nsite-freshness  acknowledged  ${userInfo().username}  `
    )
    expect(json(await bash("./probe.sh", token))).toMatchObject({ delivered: [], suppressed: [{ alertId }] })

    behind(0)
    expect(json(await bash("./probe.sh", token))).toMatchObject({ state: "ok", delivered: [] })
    const late = await bash(asPrinted(acknowledge.blocks("bash")[0]!))
    expect(late.status).toBe(1)
    expect(`${late.stdout}${late.stderr}`).toContain("alert_not_open")

    behind(61)
    const reopened = json(await bash("./probe.sh", token))
    expect(reopened.delivered).toHaveLength(1)
    expect(reopened.delivered[0].alertId).not.toBe(alertId)
    expect(pages).toHaveLength(2)
  }, 240_000)

  it("records without a destination, names a missing credential, and pages once one is configured", async () => {
    const none = project((config) => delete config["telegram"])
    const recorded = await none.bash("./probe.sh")
    expect(recorded.status).toBe(0)
    expect(`${recorded.stdout}${recorded.stderr}`).toContain("no destination configured; recorded only")

    const { bash } = project()
    const missing = await bash("./probe.sh")
    expect(missing.status).toBe(0)
    expect(`${missing.stdout}${missing.stderr}`).toContain("SMITHERS_ALERT_TELEGRAM_TOKEN")
    expect(json(await bash("smthrs alerts list --run site --json")).alerts).toMatchObject([{ state: "raised" }])
    expect(pages).toEqual([])
    expect(json(await bash("./probe.sh", token)).delivered).toHaveLength(1)
    expect(pages).toHaveLength(1)
  }, 240_000)

  it("exits 0 when the page fails and sends it again on the next report", async () => {
    const { bash } = project()
    answer = 500
    const failed = json(await bash("./probe.sh", token))
    expect(failed).toMatchObject({ delivered: [], failed: [{ condition: "site-freshness" }] })
    answer = 200
    expect(json(await bash("./probe.sh", token)).delivered).toHaveLength(1)
  }, 120_000)

  it("repeats after repeatMs, waits for afterMs, and pages a probe the file does not name as a warning", async () => {
    const { bash } = project((config) => {
      config["probes"]["site-freshness"].repeatMs = 1
      delete config["defaults"].severity
    })
    json(await bash("./probe.sh", token))
    const reminded = await eventually("a reminder", async () => {
      const report = json(await bash("./probe.sh", token))
      return report.delivered.length > 0 ? report : undefined
    })
    expect(reminded.delivered[0]).toHaveProperty("reminder")

    // A report also sends any reminder that is due, so look only at the probe it names.
    const delivered = async (name: string) => {
      const ran = await bash(
        `smthrs alerts report --run site --probe ${name} --state failing --summary "checked" --json`,
        token
      )
      return json(ran).delivered.filter((alert: { condition: string }) => alert.condition === name)
    }
    expect(await delivered("disk-space")).toEqual([])
    expect(await delivered("unnamed")).toMatchObject([{ condition: "unnamed", severity: "warning" }])
  }, 240_000)

  it.each([
    ["an unknown key", { probes: {}, colour: "red" }, "colour"],
    ["a bad value", { probes: { site: { afterMs: "soon" } } }, "afterMs"]
  ])("refuses %s with exit status 2 and names the field", async (_, config, field) => {
    const { bash, write } = project()
    write(".smithers/alerts.json", JSON.stringify(config))
    const refused = await bash("./probe.sh", token)
    expect(refused.status).toBe(2)
    expect(`${refused.stdout}${refused.stderr}`).toContain(field)
    expect(pages).toEqual([])
  }, 60_000)
})
