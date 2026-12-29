import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import * as Tui from "../src/commands/Tui.ts"
import * as Environment from "../src/ExecutionEnvironment.ts"

it("opens a one-off device through the strict SSH transport without changing the registry", async () => {
  const home = await mkdtemp(join(tmpdir(), "agent-device-"))
  const source = { HOME: home, PATH: home, OPENAI_API_KEY: "absent-on-transport" }
  try {
    await writeFile(
      join(home, "ssh"),
      `#!/bin/sh
[ -z "$OPENAI_API_KEY" ] || exit 77
printf '%s\\n' "$@" > "$HOME/transport"
exit 23
`,
      { mode: 0o700 }
    )
    const result = await Tui.run({
      environment: "ssh://me@build/Project%20One",
      print: "what's changed?",
      approve: "deny",
      continue: true
    }, source)
    expect(result).toBe(23)
    const args = (await readFile(join(home, "transport"), "utf8")).split("\n")
    expect(args).toEqual(expect.arrayContaining([
      "me@build",
      "-T",
      "StrictHostKeyChecking=yes",
      "ForwardAgent=no",
      "ClearAllForwardings=yes"
    ]))
    const command = args.at(-2)!
    expect(command).toContain("cd '/Project One'")
    expect(command).toContain("$HOME/.smthrs/bin")
    expect(command).toContain("'--continue'")
    expect(command).toContain("'--approve' 'deny'")
    expect(await Environment.list(source)).toEqual([])
    expect(await Tui.run({ environment: "ssh://build/dir" }, source)).toBe(23)
    const interactive = await readFile(join(home, "transport"), "utf8")
    expect(interactive).toContain("-tt\n")
    expect(interactive).toContain("'--approve' 'ask'")
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it("refuses ambiguous and malformed device addresses before launching", async () => {
  for (
    const target of [
      "host",
      "/repo",
      "host:22/repo",
      "user:pass@host/a",
      "-oProxy/a",
      "a@b@c/x",
      "host/dir%0a",
      "host/%",
      "host/dir?foo",
      "host/a#b",
      "host/%00",
      "ho st/x"
    ]
  ) {
    await expect(Tui.run({ environment: "ssh://" + target }, {})).rejects.toThrow("ssh://")
  }
  await expect(Tui.run({ environment: "ssh://build/repo", box: "a/b/c" }, {})).rejects.toThrow("--box")
  await expect(Tui.run({ environment: "ssh://build/repo", directory: "/other" }, {})).rejects.toThrow("directory")
})
