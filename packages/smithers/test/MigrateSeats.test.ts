/** `smthrs migrate --apply` resolves the subscription seats every other verb takes. */
import { Effect } from "effect"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it } from "vitest"
import * as Migrate from "../src/commands/Migrate.ts"

const temporary: Array<string> = []
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** A 0.x project with one workflow, and a `claude` on PATH that is signed out. */
const project = () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-seats-"))
  temporary.push(root)
  mkdirSync(join(root, "bin"))
  mkdirSync(join(root, "workflows"))
  writeFileSync(join(root, "bin", "claude"), "#!/bin/sh\necho '{\"loggedIn\":false}'\nexit 1\n")
  chmodSync(join(root, "bin", "claude"), 0o755)
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "legacy", private: true, dependencies: { "smithers-orchestrator": "0.22.0" } })
  )
  writeFileSync(
    join(root, "workflows", "hello.tsx"),
    `/** @jsxImportSource smithers-orchestrator */
import { createSmithers } from "smithers-orchestrator"
import { z } from "zod"
const { Task, Workflow, outputs, smithers } = createSmithers({ hello: z.object({ text: z.string() }) })
export default smithers(() => <Workflow name="hello"><Task id="hello" output={outputs.hello}>{{ text: "hi" }}</Task></Workflow>)
`
  )
  return root
}

const apply = async (root: string, seat: string) => {
  const outcome = await Effect.runPromise(Migrate.run({
    target: root,
    scan: false,
    apply: true,
    seat,
    acknowledgeRunState: false,
    allowNoVcs: true,
    keepOldSources: false,
    verifyUnconfined: true
  }, { environment: { PATH: `${join(root, "bin")}:/usr/bin:/bin`, HOME: root } }))
  if (outcome._tag !== "Reported") throw new Error(outcome.message)
  return outcome.report.followUps.map((entry) => entry.text).join("\n")
}

it("sends a claude-code seat to the machine's Claude Code, not to an API-key route", async () => {
  const followUps = await apply(project(), "claude-code:opus")
  expect(followUps).toContain("claude-code:opus seat cannot run")
  expect(followUps).not.toContain("No route is configured")
}, 60_000)

it("still names the key an API seat is missing", async () => {
  expect(await apply(project(), "anthropic:some-model")).toContain("ANTHROPIC_API_KEY")
}, 60_000)
