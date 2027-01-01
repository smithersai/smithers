import { spawnSync } from "node:child_process"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"
import { encodeFrame, parseCoordinatorEvent, workerTag } from "../../src/replay/CoordinatorProtocol.ts"
import { resolveCoordinatorEntry } from "../../src/replay/CoordinatorTrust.ts"
import { coordinatorArgv } from "../../src/replay/CoordinatorWorker.ts"
import { temp } from "../execution/host.ts"
import { plannerEnvironment } from "../replay/fixture.ts"

const cli = fileURLToPath(new URL("../../../smithers/bin/smithers.mjs", import.meta.url))
const tag = workerTag()

const refusalOf = (args: ReadonlyArray<string>, strictGenerated: boolean) => {
  const entry = resolveCoordinatorEntry([process.execPath, cli])
  if (!entry) throw new Error("Missing Smithers CLI")
  const [node, ...argv] = coordinatorArgv(entry)
  const input = encodeFrame({ type: "hello", tag }) +
    encodeFrame({
      type: "run",
      id: "1",
      cwd: Path.dirname(String(args[2])),
      args,
      env: {},
      strictGenerated,
      outputMode: "all"
    }) +
    encodeFrame({ type: "shutdown" })
  const child = spawnSync(node!, argv, { input, encoding: "utf8", timeout: 90000, env: plannerEnvironment() })
  if (child.error) throw child.error
  return child.stdout.trimEnd().split("\n").map((line) => parseCoordinatorEvent(line, tag))
    .find((event) => event?.type === "error")
}

it("refuses a synthesized workspace file run without --ignore-repo-declarations (ADR-11)", () => {
  const declaration = Path.join(temp("coordinator-declared"), "WORKSPACE.smithers")
  Fs.writeFileSync(declaration, "export const Workspace = {}\n")
  const args = ["--version", "--workspace-file", declaration]
  expect(refusalOf(args, true)).toMatchObject({ id: "1", message: "missing --ignore-repo-declarations" })
  // A request that is not marked generated but names a workspace file is held to the same rule.
  expect(refusalOf(args, false)).toMatchObject({ id: "1", message: "missing --ignore-repo-declarations" })
  expect(refusalOf([...args, "--ignore-repo-declarations"], true)?.message).not.toBe(
    "missing --ignore-repo-declarations"
  )
}, 120_000)
