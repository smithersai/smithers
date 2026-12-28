/** Several processes on one data directory and port: who hosts, who joins, and what happens when the host leaves. */
import * as fs from "node:fs"
import * as path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { authorization, call, makeBench, sleeper, until } from "./support.ts"

type Bench = Awaited<ReturnType<typeof makeBench>>
const benches: Array<Bench> = []
const bench = async (): Promise<Bench> => {
  const made = await makeBench()
  benches.push(made)
  return made
}

afterEach(async () => {
  for (const made of benches.splice(0)) await made.close()
})

const done = (client: Parameters<typeof call>[0], runId: string) =>
  until(`run ${runId}`, async () => {
    const view = await call(client, "run_show", { run: runId })
    return view.status === "completed" || view.status === "failed" || view.status === "cancelled" ? view : undefined
  })

describe("sessions that share a debugger", () => {
  it("keeps a joined session working when the hosting session closes, and finishes the run it left", async () => {
    const { session } = await bench()
    const first = await session()
    const second = await session()
    await call(first, "script_save", { id: "slow", source: sleeper("slow", 4) })
    const started = await call(first, "script_run", { id: "slow", input: JSON.stringify({ label: "left" }) })
    expect((await call(second, "run_show", { run: started.runId })).status).toBe("running")
    await first.close()

    expect((await call(second, "script_list")).scripts).toMatchObject([{ id: "slow", runs: 1 }])
    expect(await done(second, started.runId)).toMatchObject({ status: "completed", result: JSON.stringify("left done") })
    // The session that took over hosts for the next one too.
    const third = await session()
    expect((await call(third, "script_list")).scripts).toHaveLength(1)
    await second.close()
    expect((await call(third, "run_list")).runs.map((run: any) => run.runId)).toEqual([started.runId])
  })

  it("starts one debugger when two sessions start at once", async () => {
    const { session } = await bench()
    const [left, right] = await Promise.all([session(), session()])
    await call(left, "script_save", { id: "slow", source: sleeper("slow", 1) })
    expect((await call(right, "script_list")).scripts.map((script: any) => script.id)).toEqual(["slow"])
    const run = await call(right, "script_run", { id: "slow", input: JSON.stringify({ label: "both" }), wait: true })
    expect(run).toMatchObject({ status: "completed", result: JSON.stringify("both done") })
    expect((await call(left, "run_list")).runs.map((entry: any) => entry.runId)).toEqual([run.runId])
  })

  it("records saves that arrive together one after another", async () => {
    const { post, serve } = await bench()
    await serve()
    const texts = [1, 2, 3, 4].map((seconds) => sleeper("slow", seconds))
    const saves = await Promise.all(texts.map((source) => post("script/save", { id: "slow", source })))
    expect(saves.map(({ body }) => [body.data.saved, body.data.revision])).toEqual([[true, 1], [true, 2], [true, 3], [true, 4]])
    const opened = await post("script/open", { id: "slow" })
    expect(opened.body.data.revisions.map((entry: any) => entry.revision)).toEqual([1, 2, 3, 4])
    expect(opened.body.data.source).toBe(texts[3])
  })

  it("refuses a second debugger on the same data directory, and names the first", async () => {
    const { dataDir, serve, url } = await bench()
    const other = await bench()
    await serve()
    const refused = await other.cli("serve", "--data", dataDir)
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain(`${dataDir} is in use by the debugger at ${url}`)
  })
})

describe("who may run a command", () => {
  it("needs the token in the data directory, which `link` puts in the UI's address", async () => {
    const { cli, dataDir, post, serve, url } = await bench()
    const child = await serve()
    let printed = ""
    child.stderr!.on("data", (chunk) => printed += String(chunk))
    const source = sleeper("slow", 1)
    for (const headers of [{}, { authorization: "Bearer guess" }]) {
      expect(await post("script/save", { id: "slow", source }, headers)).toMatchObject({ status: 401, body: { error: { code: "unauthorized" } } })
      expect((await fetch(`${url}/mcp`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" })).status).toBe(401)
    }
    expect((await post("script/list", {})).body.data.scripts).toEqual([])
    const token = authorization(dataDir).authorization!.replace("Bearer ", "")
    expect((await cli("link")).stdout).toBe(`${url}/#token=${token}\n`)
    // It is a credential: nothing a log or an agent's transcript keeps holds it.
    expect(printed).not.toContain(token)
    for (const [command, body] of [["doctor", {}], ["ui/set", { enabled: false }]] as const) expect(JSON.stringify(await post(command, body))).not.toContain(token)
    expect((await cli("doctor")).stdout).not.toContain(token)
  })

  it("says so when there is no debugger to link to", async () => {
    const { cli, url } = await bench()
    expect(await cli("link")).toMatchObject({ code: 1, stdout: "", stderr: `smithers-debugger: No debugger serves ${url}\n` })
  })
})

describe("a start that cannot work", () => {
  it("names the flag and creates nothing", async () => {
    const { cli } = await bench()
    const missing = await cli("serve", "--data", "--ui")
    expect(missing).toMatchObject({ code: 2, stderr: "smithers-debugger: --data needs a value\n" })
    expect(fs.existsSync(path.resolve("--ui"))).toBe(false)
    expect((await cli("serve", "--port", "abc")).stderr).toContain("--port takes a whole number from 1 to 65535, not \"abc\"")
  })

  it("leaves another project's directory as it was", async () => {
    const { cli, dataDir } = await bench()
    fs.writeFileSync(path.join(dataDir, "package.json"), "{\"name\":\"my-app\"}")
    fs.mkdirSync(path.join(dataDir, "node_modules", "effect"), { recursive: true })
    for (const command of [["serve"], ["script", "list"]]) {
      const refused = await cli(...command)
      expect(refused.code).not.toBe(0)
      expect(refused.stdout + refused.stderr).toContain("holds files that are not a debugger's")
    }
    expect(fs.readdirSync(dataDir).sort()).toEqual(["node_modules", "package.json"])
    expect(fs.lstatSync(path.join(dataDir, "node_modules", "effect")).isSymbolicLink()).toBe(false)
  })
})
