import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { isPublicAddress, jsonIn, publicLookup, publicProxy } from "../local/outbound.ts"

const cli = fileURLToPath(new URL("../local/cli.ts", import.meta.url))
let home: string
before(async () => {
  home = await mkdtemp(join(tmpdir(), "research-cli-"))
  await mkdir(join(home, "bin"))
  // Stands in for Claude Code. It answers each role in the shape the prompt asks for.
  await writeFile(
    join(home, "bin", "claude"),
    `#!${process.execPath}
const args = process.argv
let input = ""
if (args.includes("--version")) process.exit(0)
process.stdin.on("data", (part) => input += part).on("end", () => {
  if (!/^http:..127.0.0.1:/.test(process.env.HTTPS_PROXY)) { console.error("No guard"); process.exit(1) }
  if (process.env.CLAUDE_FAILS) { console.error("Not logged in"); process.exit(1) }
  const system = args[args.indexOf("--system-prompt") + 1]
  const tools = args[args.indexOf("--tools") + 1]
  const { index } = JSON.parse(input)
  const say = (value) => console.log(JSON.stringify({ result: "Here it is:\\n\`\`\`json\\n" + JSON.stringify(value) + "\\n\`\`\`" }))
  if (system.includes("research planner. Design")) say({ briefs: ["Look " + Date.now()] })
  else if (tools) say({ findings: index ? [] : [{ claim: "A claim", url: "https://unresolved.example/", evidence: "Seen.",
    quote: "five or more words from a page", relevance: 5, strength: 5 }] })
  else say({ summary: "Reviewed.", decision: "direct", reason: "More to find.", priority: 3, children: [] })
})
`
  )
  await chmod(join(home, "bin", "claude"), 0o755)
})
after(() => rm(home, { recursive: true, force: true }))

const run = async (args: readonly string[], env: Record<string, string> = {}) => {
  const { OPENAI_API_KEY: _, ...clean } = process.env
  const child = spawn(process.execPath, ["--import", import.meta.resolve("vibelang/register"), cli, ...args], {
    cwd: home,
    env: { ...clean, INIT_CWD: home, PATH: [join(home, "bin"), dirname(process.execPath), process.env["PATH"]].join(delimiter), ...env }
  })
  const [out, err, code] = await Promise.all([
    child.stdout.setEncoding("utf8").toArray(),
    child.stderr.setEncoding("utf8").toArray(),
    new Promise<number | null>((done) => child.on("close", done))
  ])
  return { out: out.join(""), err: err.join(""), code }
}

test("mistakes are explained in one line and exit 2", { timeout: 60_000 }, async () => {
  const cases: readonly (readonly [readonly string[], RegExp])[] = [
    [["ask"], /Write the question after ask/],
    [["ask", "x".repeat(301)], /The limit is 300/],
    [["ask", "Q", "--searches", "4"], /from 5 to 100/],
    [["ask", "Q", "--model", "gpt"], /claude or openai/],
    [["ask", "Q", "--model", "openai"], /Set OPENAI_API_KEY/],
    [["check"], /No questions in/],
    [["check", "../../etc"], /No question named/],
    [["check", "--searches", "9"], /--searches belongs to ask/],
    [["frobnicate"], /There is no frobnicate command/],
    [["ask", "Q", "--bogus"], /bogus/]
  ]
  const results = await Promise.all(cases.map(async ([args, expected], index) => {
    const { code, err } = await run([...args, "--dir", `m${index}`])
    return [args.join(" ").slice(0, 40), code, expected.test(err), /\n\s+at /.test(err)]
  }))
  assert.deepEqual(results, results.map(([name]) => [name, 2, true, false]))
})

test("demo writes a page and a Markdown file without the engine's log", { timeout: 60_000 }, async () => {
  const { code, err, out } = await run(["demo"])
  assert.equal(code, 0, err)
  assert.match(out, /Pass 1\nFirst answer[^]*Pass 2\nNo change[^]*Pass 3\nANSWER CHANGED/)
  assert.doesNotMatch(out + err, /flow\.model|runId/)
  assert.match(await readFile(join(home, ".research/demo/answer.html"), "utf8"), /^<!doctype html>/)
  assert.match(await readFile(join(home, ".research/demo/answer.md"), "utf8"), /^# How many messages/)
})

test("ask uses the local Claude login, check continues the same question, and a failure exits 1", { timeout: 90_000 }, async () => {
  const asked = await run(["ask", "What is it?"])
  assert.equal(asked.code, 0, asked.err)
  assert.match(asked.out, /No supported answer yet[^]*1 finding: 0 with the quote on the page, 0 without it, 1 that could not be checked/)
  assert.match((await run(["list"])).out, /what-is-it\n  What is it\?/)
  assert.match((await run(["ask", "What is it?"])).err, /already open. Run: pnpm -C \S+ research check what-is-it/)
  const failed = await run(["check", "what-is-it"], { CLAUDE_FAILS: "1" })
  assert.equal(failed.code, 1)
  assert.match(failed.err, /Not logged in[^]*Failed planning the searches[^]*Details: \.research\/what-is-it\/engine\.log/)
  const absent = await run(["check", "what-is-it"], { PATH: dirname(process.execPath) })
  assert.deepEqual([absent.code, /Claude Code is not installed/.test(absent.err), /ENOENT/.test(absent.err)], [1, true, false])
  const unsaved = await run(["ask", "Something else?"], { PATH: dirname(process.execPath) })
  assert.deepEqual([unsaved.code, (await run(["list"])).out.includes("Something else")], [2, false])
  const [again, ...others] = JSON.parse((await run(["check", "--json"])).out)
  assert.equal(others.length, 0)
  assert.equal(again.tree.round, 2)
  assert.equal(again.findings.length, 1)
})

test("one question that cannot run does not stop the others, and a refused ask saves nothing", { timeout: 90_000 }, async () => {
  const dir = ["--dir", "many"]
  const refused = await run(["ask", "Alpha?", "--model", "openai", ...dir])
  assert.deepEqual([refused.code, (await run(["list", "--json", ...dir])).out.trim()], [2, "[]"])
  for (const question of ["Alpha?", "Demo", "\u6570\u636e\u5e93\u662f\u4ec0\u4e48", "\u4ec0\u4e48\u662f\u961f\u5217", "Alpha!"]) {
    const { code, err } = await run(["ask", question, ...dir])
    assert.equal(code, 0, `${question}: ${err}`)
  }
  const kept = JSON.parse((await run(["list", "--json", ...dir])).out) as { name: string; question: string }[]
  assert.equal(new Set(kept.map(({ name }) => name)).size, 5)
  assert.ok(!kept.some(({ name }) => name === "demo"), "the demo would overwrite it")
  assert.match((await run(["ask", "Alpha!", ...dir])).err, /already open\. Run: pnpm -C \S+ research check alpha-[0-9a-f]{8} --dir 'many'/)
  // Another process holds the first question.
  const lock = new DatabaseSync(join(home, "many", "alpha", "lock"))
  lock.exec("BEGIN EXCLUSIVE")
  const broken = join(home, "many", "broken")
  await mkdir(broken)
  await writeFile(join(broken, "campaign.json"), "{\"question\":")
  const checked = await run(["check", "--json", ...dir])
  lock.close()
  assert.equal(checked.code, 1)
  assert.match(checked.err, /broken: many\/broken\/campaign\.json is not readable/)
  assert.match((await run(["list", ...dir])).out, /broken\n[^]*not readable/)
  await rm(broken, { recursive: true })
  assert.match(checked.err, /alpha: Another pass is running for this question/)
  assert.equal(JSON.parse(checked.out).length, 4)
  assert.equal((await run(["check", "alpha", ...dir])).code, 0, "a lock ends with the process that held it")
})

test("the page reader connects only to public addresses", async () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "2002:7f00:1::", "64:ff9b::7f00:1"]) {
    assert.equal(isPublicAddress(address), false, address)
  }
  for (const address of ["93.184.215.14", "1.1.1.1", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(address), true, address)
  const local = await new Promise<Error | null>((done) => publicLookup("localhost", { all: true }, (error) => done(error)))
  assert.match(String(local), /not a public host/)
})

test("the model's own web tool cannot reach a private host", async () => {
  const { hostname, port } = new URL(await publicProxy())
  const through = (target: string) =>
    new Promise<number | undefined>((done) =>
      request({ host: hostname, port, method: "CONNECT", path: target, agent: false })
        .on("connect", ({ statusCode }, socket) => {
          socket.destroy()
          done(statusCode)
        }).on("error", () => done(undefined)).end()
    )
  for (const target of ["127.0.0.1:443", "[::1]:443", "10.0.0.1:443", "169.254.169.254:443", "localhost:443", "1.1.1.1:80", "nonsense"]) {
    assert.equal(await through(target), 403, target)
  }
  const plain = await fetch(`http://${hostname}:${port}/`)
  assert.equal(plain.status, 403)
})

test("a JSON object is taken out of the words around it", () => {
  assert.equal(jsonIn("Sure:\n```json\n{\"a\":{\"b\":1}}\n```"), "{\"a\":{\"b\":1}}")
  assert.equal(jsonIn("Plan {draft} first:\n{\"a\":\"} {\"}\nThen {\"b\":2}"), "{\"a\":\"} {\"}")
  assert.equal(jsonIn("no object"), "no object")
})
