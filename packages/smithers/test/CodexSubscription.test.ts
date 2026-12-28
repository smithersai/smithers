/**
 * Installing Codex, signing in to it and opting in to its login are separate
 * steps, and each one missing is reported as itself. A recheck sees a Claude
 * sign-in at once.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import * as Providers from "../src/Providers.ts"

const directories: Array<string> = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** A `PATH` directory holding one executable. */
const onPath = (name: string, script = "exit 0"): string => {
  const directory = mkdtempSync(join(tmpdir(), "smthrs-codex-subscription-"))
  directories.push(directory)
  writeFileSync(join(directory, name), `#!/bin/sh\n${script}\n`)
  chmodSync(join(directory, name), 0o755)
  return directory
}

const saved = JSON.stringify({ tokens: { access_token: "fixture-access-token", account_id: "fixture-account" } })
const host = (environment: Readonly<Record<string, string | undefined>>, login?: string): Providers.Host => ({
  environment: { CODEX_HOME: "/codex", ...environment },
  homeDirectory: "/home/op",
  readFile: (path) => path === "/codex/auth.json" ? login : undefined
})
const chatgpt = { SMITHERS_OPENAI_AUTH: "chatgpt" }

describe.skipIf(process.platform === "win32")("Providers.codexSubscription", () => {
  it("asks for every step on a bare machine", async () => {
    expect(await Providers.codexSubscription(host({}))).toEqual({
      installed: false,
      signedIn: false,
      optedIn: false,
      available: false,
      reason: "Codex is not installed",
      setupHint:
        "install Codex (https://developers.openai.com/codex/cli), then run `codex login --device-auth`, then set SMITHERS_OPENAI_AUTH=chatgpt"
    })
  })

  it("does not take the opt-in for a login", async () => {
    expect(await Providers.codexSubscription(host({ ...chatgpt, PATH: onPath("codex") }))).toMatchObject({
      installed: true,
      signedIn: false,
      optedIn: true,
      available: false,
      reason: "Codex is not signed in to ChatGPT",
      setupHint: "run `codex login --device-auth`"
    })
  })

  it("does not take a saved login for the opt-in, and returns none of it", async () => {
    const found = await Providers.codexSubscription(host({}, saved))

    expect(found).toMatchObject({
      signedIn: true,
      optedIn: false,
      available: false,
      setupHint: "set SMITHERS_OPENAI_AUTH=chatgpt"
    })
    expect(JSON.stringify(found)).not.toContain("fixture-")
  })

  it("is available once both are done", async () => {
    expect(await Providers.codexSubscription(host(chatgpt, saved))).toMatchObject({ available: true, setupHint: "" })
  })

  it.each([
    ["an API-key login", JSON.stringify({ OPENAI_API_KEY: "fixture-key" })],
    ["a damaged file", "{"]
  ])("does not count %s as a ChatGPT login", async (_name, login) => {
    expect(await Providers.codexSubscription(host(chatgpt, login))).toMatchObject({ signedIn: false, available: false })
  })

  it("needs no local login behind a model proxy that serves ChatGPT", async () => {
    const proxied = { ...chatgpt, SMITHERS_MODEL_PROXY_URL: "https://proxy.test" }

    expect(await Providers.codexSubscription(host(proxied))).toMatchObject({ signedIn: false, available: true })
    expect(await Providers.codexSubscription(host({ ...proxied, SMITHERS_MODEL_PROXY_PROVIDERS: "anthropic" })))
      .toMatchObject({ available: false })
  })
})

describe.skipIf(process.platform === "win32")("Providers.claudeCodeLogin recheck", () => {
  const answer = (status: object) => `echo probe >> "\${0%/*}/probes"\necho '${JSON.stringify(status)}'`

  it("sees a sign-in made since a cached signed-out answer, then shares it", async () => {
    const directory = onPath("claude", answer({ loggedIn: false }))
    const probes = () => readFileSync(join(directory, "probes"), "utf8").trim().split("\n").length
    const environment = { PATH: directory }

    expect((await Providers.claudeCodeLogin(environment))?.loggedIn).toBe(false)
    writeFileSync(
      join(directory, "claude"),
      `#!/bin/sh\n${answer({ loggedIn: true, authMethod: "claude.ai" })}\n`
    )
    expect((await Providers.claudeCodeLogin(environment))?.loggedIn).toBe(false)
    expect(probes()).toBe(1)
    expect((await Providers.claudeCodeLogin(environment, { recheck: true }))?.loggedIn).toBe(true)
    expect(probes()).toBe(2)
    expect((await Providers.claudeCodeLogin(environment, { recheck: true }))?.loggedIn).toBe(true)
    expect(probes()).toBe(2)
  })
})
