/** Runs a documentation page's own commands against the real `smthrs` executable. */
import * as Audience from "@smthrs/build-cli/Audience"
import { spawn } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { makeCli } from "../../src/Cli.ts"
import { childEnvironment } from "./node-child.ts"

const executable = fileURLToPath(new URL("../../src/bin.ts", import.meta.url))

/** One page, or one of its sections, and the fenced blocks it prints. */
export interface Page {
  readonly text: string
  readonly blocks: (language: string) => ReadonlyArray<string>
  /** The part under one heading, up to the next heading of the same level or above. */
  readonly section: (heading: string) => Page
}

const page = (text: string): Page => ({
  text,
  blocks: (language) =>
    [...text.matchAll(new RegExp("^```" + language + "\\n([\\s\\S]*?)^```$", "gm"))].map((match) => match[1]!),
  section: (heading) => {
    // Code is blanked first, so a shell comment is not taken for a heading.
    const prose = text.replace(/^```[\s\S]*?^```$/gm, (code) => " ".repeat(code.length))
    const start = prose.indexOf(`\n${heading}\n`)
    if (start < 0) throw new Error(`The page has no section ${heading}`)
    const from = start + heading.length + 2
    const body = text.slice(from)
    const end = prose.slice(from).search(new RegExp(`^#{1,${heading.indexOf(" ")}} `, "m"))
    return page(end < 0 ? body : body.slice(0, end))
  }
})

/** Reads `docs/<path>`. */
export const readPage = (path: string): Page =>
  page(readFileSync(new URL(`../../docs/${path}`, import.meta.url), "utf8"))

/** What one shell command printed. */
export interface Ran {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

/** A project directory with `smthrs` on its PATH and nothing of the operator's in its environment. */
export const makeProject = (environment: Readonly<Record<string, string>> = {}) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "smthrs-page-")))
  const root = join(home, "app")
  mkdirSync(join(home, "bin"))
  mkdirSync(root)
  const command = join(home, "bin", "smthrs")
  writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" --no-warnings "${executable}" "$@"\n`)
  chmodSync(command, 0o755)
  const env = (extra: Readonly<Record<string, string>>) =>
    childEnvironment({
      PATH: `${join(home, "bin")}:${process.env["PATH"] ?? ""}`,
      TMPDIR: process.env["TMPDIR"],
      HOME: home,
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_DATA_HOME: join(home, "data"),
      SMITHERS_BACKEND: "sqlite",
      // A source checkout has no bundled native helper, so the run that built one names it.
      SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: process.env["SMITHERS_WORKSPACE_JJ_EXPORT_BINARY"],
      GIT_CONFIG_NOSYSTEM: "1",
      ...environment,
      ...extra
    })
  const start = (script: string, extra: Readonly<Record<string, string>> = {}, cwd = root) =>
    spawn("bash", ["--norc", "--noprofile", "-c", script], { cwd, env: env(extra), stdio: ["ignore", "pipe", "pipe"] })
  return {
    home,
    root,
    /** Starts a command that keeps running, such as a server. `exec` keeps signals on the program itself. */
    start,
    /** Runs a printed block to its end. */
    bash: (script: string, extra: Readonly<Record<string, string>> = {}, cwd = root) =>
      new Promise<Ran>((resolve, reject) => {
        const child = start(script, extra, cwd)
        let stdout = ""
        let stderr = ""
        child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text))
        child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text))
        const timer = setTimeout(() => child.kill("SIGKILL"), 120_000)
        child.on("error", reject)
        child.on("close", (status) => {
          clearTimeout(timer)
          resolve({ status, stdout, stderr })
        })
      }),
    write: (path: string, text: string, mode = 0o644) => {
      mkdirSync(join(root, path, ".."), { recursive: true })
      writeFileSync(join(root, path), text, { mode })
    },
    remove: () => rmSync(home, { recursive: true, force: true })
  }
}

/** What one printed command shows at a terminal. The command itself runs here, with only the streams replaced. */
export const atTerminal = async (command: string, environment: Record<string, string> = {}) => {
  let stdout = ""
  const codes: Array<number> = []
  const write = (text: string) => void (stdout += text)
  const exit = (code: number) => void codes.push(code)
  const words = [...command.trim().split(/\s+/).slice(1), "--audience", "human", "--silent"]
  const presentation = Audience.fromArguments(words, { env: environment, stdout: true, stderr: false })
  const streams = { stdout: { isTTY: true, columns: 80, write }, stderr: { isTTY: false, columns: 80, write } }
  await makeCli({ environment, ...streams, exit, presentation })
    .serve(Audience.incurArguments(words, presentation), { env: environment, stdout: write, exit })
  if (codes.some((code) => code !== 0)) throw new Error(`${command} exited ${codes.join(", ")}: ${stdout}`)
  return stdout
}

/** Stops a server and waits for it, so it cannot write into a removed directory. */
export const stop = async (child: ReturnType<ReturnType<typeof makeProject>["start"]>): Promise<number | null> => {
  if (child.exitCode !== null || child.signalCode !== null) return child.exitCode
  const closed = new Promise<number | null>((resolve) => child.once("close", (code) => resolve(code)))
  child.kill("SIGTERM")
  const timer = setTimeout(() => child.kill("SIGKILL"), 20_000)
  const code = await closed
  clearTimeout(timer)
  return code
}

/** Polls until `read` answers something, and fails with `what` when it never does. */
export const eventually = async <A>(what: string, read: () => A | undefined | Promise<A | undefined>): Promise<A> => {
  const deadline = Date.now() + 90_000
  for (;;) {
    const value = await read()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}
