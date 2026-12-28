/**
 * `issue-claim` through the flow API: the real graph, the real layer and a
 * real child process running `issue-claim.mjs`. The failure case is the
 * module's own refusal of a malformed issue reference, before any GitHub call.
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto"
import { FlowEngine } from "@smthrs/engine"
import { Fault, Interpreter } from "@smthrs/flow"
import { Cause, Effect, Exit, Layer, Option } from "effect"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import IssueClaim, { argv, layer, Request } from "./flow.ts"

const run = (payload: typeof Request.Type, executionId: string) =>
  Effect.runPromiseExit(
    IssueClaim.execute(payload, { executionId }).pipe(
      Effect.provide(
        Interpreter.layerWithImplementations(IssueClaim, layer).pipe(
          Layer.provideMerge(FlowEngine.layerMemory),
          Layer.provideMerge(NodeCrypto.layer)
        )
      )
    )
  )

test("the payload maps to the module's argument array", () => {
  assert.deepEqual(argv({ command: "check", issue: "smithers#1" }), ["check", "smithers#1"])
  assert.deepEqual(argv({ command: "claim", issue: "o/r#2", by: "agent/one", note: "why" }), [
    "claim",
    "o/r#2",
    "--by=agent/one",
    "--note=why"
  ])
  assert.deepEqual(
    argv({
      command: "comment",
      issue: "o/r#3",
      bodyFile: "receipt.md",
      close: true,
      landed: "abc",
      receipts: ["a.json", "b.json"],
      release: true,
      force: true
    }),
    [
      "comment",
      "o/r#3",
      "--force",
      "--body-file=receipt.md",
      "--close",
      "--landed=abc",
      "--receipt=a.json",
      "--receipt=b.json",
      "--release"
    ]
  )
  assert.deepEqual(
    argv({ command: "comment", issue: "o/r#4", close: true, reason: "duplicate", note: "#5", pr: true }),
    [
      "comment",
      "o/r#4",
      "--note=#5",
      "--close",
      "--reason=duplicate",
      "--pr"
    ]
  )
})

test("a malformed issue reference is the module's typed refusal, before any GitHub call", async () => {
  const exit = await run({ command: "check", issue: "not-an-issue" }, "issue-claim-malformed")
  assert.ok(Exit.isFailure(exit))
  const failure = JSON.stringify(exit.cause)
  assert.match(failure, /automation\/ModuleFailed/)
  assert.match(failure, /flows\/issue-claim\/issue-claim\.mjs/)
  assert.match(failure, /"exitCode":1/)
})

// A machine whose GitHub budget is spent is a wait, not the caller's mistake: the module exits 75 and changes nothing.
test("a rate-limited claim fails as a wait that names the unchanged issue", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "issue-claim-limited-"))
  const proxy = createServer((_, response) => response.end(JSON.stringify({ ok: true })))
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve))
  const gh = join(directory, "gh")
  writeFileSync(gh, "#!/bin/sh\necho 'gh: HTTP 429: API rate limit exceeded' >&2\nexit 1\n", { mode: 0o755 })
  const previous = { gh: process.env["ISSUE_CLAIM_GH"], proxy: process.env["SMITHERS_GITHUB_PROXY"] }
  process.env["ISSUE_CLAIM_GH"] = gh
  process.env["SMITHERS_GITHUB_PROXY"] = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
  t.after(() => {
    if (previous.gh === undefined) delete process.env["ISSUE_CLAIM_GH"]
    else process.env["ISSUE_CLAIM_GH"] = previous.gh
    if (previous.proxy === undefined) delete process.env["SMITHERS_GITHUB_PROXY"]
    else process.env["SMITHERS_GITHUB_PROXY"] = previous.proxy
    proxy.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const exit = await run({ command: "claim", issue: "o/r#1" }, "issue-claim-limited")
  assert.ok(Exit.isFailure(exit))
  const error = Option.getOrThrow(Cause.findErrorOption(exit.cause))
  assert.deepEqual(Fault.of(error), { class: "wait", tag: "issue-claim/RateLimited" })
  assert.match(String((error as Error).message), /o\/r#1 is unchanged/)
})
