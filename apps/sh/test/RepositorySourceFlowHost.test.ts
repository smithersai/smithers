import { Effect, Result } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { makeNodeRepositorySourceOperations } from "../src/server/NodeRepositorySourceFlowHost.vibe"
import { RepositorySourceFlowError, type RepositorySourceCallbacks } from "../worker/RepositorySourceFlowHost.vibe"
import type { ChangesetJournal } from "../worker/ChangesetFlowHost.vibe"

const input = { operationId: "add-1", actorId: "person", actorLogin: "fixture", owner: "fixture", repo: "source" }
const pin = { owner: "fixture", repo: "source", defaultBranch: "main", commitSha: "commit-a", treeSha: "tree-a" }
const entries = ["one", "two"].map((path) => ({ path, sha: `oid-${path}`, mode: "100644" as const, size: 7 }))
const receipt = { repoId: "repo", canonicalRepo: "fixture/source", defaultBranch: "main", sourceCommitOid: pin.commitSha, gitTreeOid: pin.treeSha, commitId: "bootstrap", manifestSha256: "manifest" }
const journal = () => {
  const rows = new Map<string, string>()
  const service: ChangesetJournal = {
    get: (key) => Effect.sync(() => rows.get(key) ?? null),
    put: (key, value) => Effect.sync(() => { rows.set(key, value) }),
    compareAndSwap: (key, expected, value) => Effect.sync(() => {
      if ((rows.get(key) ?? null) !== expected) return false
      rows.set(key, value)
      return true
    }),
  }
  return { rows, service }
}

describe("repository source durable host over real SQLite", () => {
  it("reboots after interrupted staging, keeps its pin and replays staged receipts", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sh-source-flow-"))
    try {
      const state = journal()
      let pins = 0
      let enumerations = 0
      let finalizes = 0
      const staged: string[] = []
      const callbacks: RepositorySourceCallbacks = {
        pin: () => Effect.sync(() => { pins++; return pin }),
        enumerate: () => Effect.sync(() => { enumerations++; return entries }),
        stage: (_input, _pin, entry) => Effect.suspend(() => {
          staged.push(entry.path)
          return entry.path === "two" && staged.length === 2 ? Effect.interrupt : Effect.succeed({ path: entry.path, kind: "file" as const, mode: 0o100644, size: 7, sha256: `digest-${entry.path}` })
        }),
        finalize: (_input, pinned, files) => Effect.sync(() => {
          expect(pinned).toEqual(pin)
          expect(files.map((entry) => entry.sha256)).toEqual(["digest-one", "digest-two"])
          finalizes++
          return receipt
        }),
      }
      const open = () => Effect.runPromise(makeNodeRepositorySourceOperations("fixture", join(directory, "journal.sqlite"), state.service, callbacks))
      await Effect.runPromiseExit((await open()).import(input))
      expect(finalizes).toBe(0)
      const restarted = await open()
      expect(await Effect.runPromise(restarted.import(input))).toEqual(receipt)
      expect(await Effect.runPromise(restarted.import(input))).toEqual(receipt)
      expect(pins).toBe(1)
      expect(enumerations).toBe(1)
      expect(staged).toEqual(["one", "two", "two"])
      expect(finalizes).toBe(1)
      const database = new DatabaseSync(join(directory, "journal.sqlite"), { readOnly: true })
      try {
        const rows = database.prepare("SELECT run_id FROM flows_runs").all() as Array<{ run_id: string }>
        expect(rows.length).toBeGreaterThanOrEqual(5)
        for (const row of rows) {
          expect(row.run_id).toMatch(/^repository-source\/add-1\/(pin|enumerate|blob\/\d+|finalize)\/\d+$/)
          expect(row.run_id).not.toContain(input.actorId)
          expect(row.run_id).not.toContain(input.owner)
          expect(row.run_id.length).toBeLessThan(256)
        }
      } finally { database.close() }
      const changed = await Effect.runPromise(Effect.result(restarted.import({ ...input, repo: "different" })))
      expect(Result.isFailure(changed) && changed.failure.code).toBe("operation_conflict")
      const actorChanged = await Effect.runPromise(Effect.result(restarted.import({ ...input, actorId: "other" })))
      expect(Result.isFailure(actorChanged) && actorChanged.failure.code).toBe("operation_conflict")
      const invalid = await Effect.runPromise(Effect.result(restarted.import({ ...input, operationId: "../../raw-person/path" })))
      expect(Result.isFailure(invalid) && invalid.failure.code).toBe("invalid_operation")
    } finally { await rm(directory, { recursive: true, force: true }) }
  }, 60_000)

  it("fences a queued retry at the durable step and retains the deadline on reopen", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sh-source-quota-"))
    try {
      const state = journal()
      const retryAtMs = Date.now() + 3_600_000
      let reads = 0
      const failure = { code: "upstream_rate_limited", message: "Retry after reset.", retryable: true, retryAtMs }
      const callbacks: RepositorySourceCallbacks = {
        pin: () => Effect.succeed(pin),
        enumerate: () => Effect.succeed(entries),
        stage: () => Effect.suspend(() => { reads++; return Effect.fail(new RepositorySourceFlowError(failure)) }),
        finalize: () => Effect.die("must not publish"),
      }
      const open = () => Effect.runPromise(makeNodeRepositorySourceOperations("fixture", join(directory, "journal.sqlite"), state.service, callbacks))
      const host = await open()
      const launch = (engine: typeof host) => Effect.runPromise(Effect.flip(engine.import(input)))
      for (const result of await Promise.all([launch(host), launch(host)])) expect(result).toMatchObject(failure)
      const before = new Map(state.rows)
      expect(await launch(await open())).toMatchObject(failure)
      expect(state.rows).toEqual(before)
      expect(reads).toBe(1)
    } finally { await rm(directory, { recursive: true, force: true }) }
  })

  it("retries a transient failure explicitly, retains permanent refusals", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sh-source-refusal-"))
    try {
      let pins = 0
      let enumerations = 0
      const callbacks: RepositorySourceCallbacks = {
        pin: () => Effect.suspend(() => ++pins === 1 ? Effect.fail(new RepositorySourceFlowError({ code: "unavailable", message: "Source unavailable.", retryable: true })) : Effect.succeed(pin)),
        enumerate: () => Effect.suspend(() => { enumerations++; return Effect.fail(new RepositorySourceFlowError({ code: "unsupported", message: "Unsupported source.", retryable: false })) }),
        stage: () => Effect.die("must not stage"),
        finalize: () => Effect.die("must not finalize"),
      }
      const host = await Effect.runPromise(makeNodeRepositorySourceOperations("fixture", join(directory, "journal.sqlite"), journal().service, callbacks))
      const first = await Effect.runPromise(Effect.result(host.import(input)))
      expect(Result.isFailure(first) && first.failure.code).toBe("unavailable")
      const second = await Effect.runPromise(Effect.result(host.import(input)))
      expect(Result.isFailure(second) && second.failure.code).toBe("unsupported")
      await Effect.runPromise(Effect.result(host.import(input)))
      expect(pins).toBe(2)
      expect(enumerations).toBe(1)
    } finally { await rm(directory, { recursive: true, force: true }) }
  }, 60_000)
})
