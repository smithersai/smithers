import { createHash } from "node:crypto"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { objectId, treeBytes } from "../worker/PublicSource.ts"

// Independent Git object fixtures; no checkout or upstream execution.
const hash = (kind: string, bytes: Uint8Array) =>
  createHash("sha1").update(`${kind} ${bytes.length}\0`).update(bytes).digest("hex")
describe("verified public Git objects", () => {
  it("matches Git's empty blob and tree identities", async () => {
    expect(await Effect.runPromise(objectId("blob", new Uint8Array()))).toBe(
      "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
    )
    expect(await Effect.runPromise(objectId("tree", treeBytes([])))).toBe(
      "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    )
  })
  it("preserves binary blob bytes", async () => {
    const bytes = Uint8Array.of(0, 255, 128, 13, 10, 0)
    expect(await Effect.runPromise(objectId("blob", bytes))).toBe(hash("blob", bytes))
  })
  it("serializes executable and symlink modes and sorts directories with slash", async () => {
    const sha = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"
    const entries = [
      { path: "a", type: "tree", mode: "040000", sha },
      { path: "a.c", type: "blob", mode: "100755", sha },
      { path: "é", type: "blob", mode: "120000", sha },
    ]
    const expected = Buffer.concat([
      Buffer.from("100755 a.c\0"),
      Buffer.from(sha, "hex"),
      Buffer.from("40000 a\0"),
      Buffer.from(sha, "hex"),
      Buffer.from("120000 é\0"),
      Buffer.from(sha, "hex"),
    ])
    expect(treeBytes(entries)).toEqual(new Uint8Array(expected))
    expect(await Effect.runPromise(objectId("tree", treeBytes(entries)))).toBe(hash("tree", expected))
  })
})

import { createServer } from "node:http"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { make, defaultPolicy } from "../worker/PublicSource.ts"

it("reads a complete immutable snapshot through a real local HTTP Git fixture", async () => {
  const bytes = Buffer.from([0, 255, 10])
  const blobSha = hash("blob", bytes)
  const entries = [{ path: "é.bin", type: "blob", mode: "100755", sha: blobSha, size: bytes.length }]
  const treeSha = hash("tree", treeBytes(entries))
  const commitSha = "a".repeat(40)
  const children = [
    { path: "run", type: "blob", mode: "100755", sha: blobSha, size: 3 },
    { path: "link", type: "blob", mode: "120000", sha: blobSha, size: 3 },
  ]
  const childSha = hash("tree", treeBytes(children))
  const rootChildren = [{ path: "dir", type: "tree", mode: "040000", sha: childSha }]
  const nestedSha = hash("tree", treeBytes(rootChildren))
  const emptyTree = hash("tree", new Uint8Array())
  const explicitEmpty = [{ path: "empty", type: "tree", mode: "040000", sha: emptyTree }]
  const explicitEmptySha = hash("tree", treeBytes(explicitEmpty))
  const nested = [...children.map((e) => ({ ...e, path: `dir/${e.path}` })), ...rootChildren]
  const primaryResetMs = (Math.ceil(Date.now() / 1000) + 3600) * 1000
  let fault = ""
  const seen: string[] = []
  const server = createServer((req, res) => {
    expect(req.headers.authorization).toBeUndefined()
    expect(req.headers.cookie).toBeUndefined()
    res.setHeader("content-type", "application/json")
    const path = req.url!
    seen.push(path)
    if (fault === "oversized") {
      res.end("x".repeat(128 * 1024 + 1))
      return
    }
    if (fault === "declared-oversized") {
      res.setHeader("content-length", String(128 * 1024 + 1))
      res.end("x")
      return
    }
    if (fault === "secondary403") {
      // Every API response can carry a reset even with ample primary quota.
      res.setHeader("x-ratelimit-remaining", "42")
      res.setHeader("x-ratelimit-reset", String(primaryResetMs / 1000))
      res.setHeader("retry-after", "185")
      res.statusCode = 403
      res.end('{"message":"You have exceeded a secondary rate limit"}')
      return
    }
    if (fault === "deferred403") {
      res.statusCode = 403
      res.setHeader("retry-after", "121")
      res.end('{"message":"Forbidden"}')
      return
    }
    if (fault === "forbidden") {
      res.statusCode = 403
      res.end('{"message":"Forbidden"}')
      return
    }
    if (fault === "rate403") {
      res.statusCode = 403
      res.setHeader("x-ratelimit-remaining", "0")
      res.setHeader("x-ratelimit-reset", String(primaryResetMs / 1000))
      res.end('{"message":"API rate limit exceeded"}')
      return
    }
    if (fault === "rate") {
      res.statusCode = 429
      res.end('{"message":"rate limit"}')
      return
    }
    if (path.includes("/commits/")) {
      res.end("x".repeat(128 * 1024 + 1))
      return
    }
    if (path === "/repos/acme/demo")
      res.end(
        JSON.stringify({
          private: fault === "private",
          full_name: fault === "rename" ? "other/demo" : "acme/demo",
          default_branch: "release/x",
        }),
      )
    else if (path === "/repos/acme/demo/branches/release%2Fx")
      res.end(
        JSON.stringify({
          name: fault === "branch-mismatch" ? "other" : "release/x",
          commit: { sha: commitSha, commit: { tree: { sha: treeSha } } },
        }),
      )
    else if (path.includes("/git/trees/") && fault === "explicit-empty")
      res.end(JSON.stringify({ sha: explicitEmptySha, truncated: false, tree: explicitEmpty }))
    else if (path.includes("/git/trees/") && fault === "root-empty")
      res.end(JSON.stringify({ sha: emptyTree, truncated: false, tree: [] }))
    else if (path.includes("/git/trees/") && fault.startsWith("nested"))
      res.end(
        JSON.stringify({
          sha: nestedSha,
          truncated: false,
          tree:
            fault === "nested-missing"
              ? nested.filter((e) => e.path !== "dir")
              : fault === "nested-corrupt"
                ? nested.map((e) => (e.path === "dir/run" ? { ...e, mode: "100644" } : e))
                : nested,
        }),
      )
    else if (path.includes("/git/trees/"))
      res.end(
        JSON.stringify({
          sha: treeSha,
          truncated: fault === "truncated",
          tree:
            fault === "mode"
              ? [{ ...entries[0], mode: "160000", type: "commit" }]
              : fault === "tree"
                ? []
                : entries,
        }),
      )
    else
      res.end(
        JSON.stringify({
          sha: blobSha,
          size: bytes.length,
          encoding: "base64",
          content: (fault === "blob" ? Buffer.from([1, 2, 3]) : bytes).toString("base64"),
        }),
      )
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address() as { port: number }
  // Test-only routing preserves the reader's fixed original URL and uses real
  // HTTP; the production make API exposes no alternate origin or transport.
  const transport = HttpClient.make((request) =>
    Effect.tryPromise({
      try: async () => {
        expect(new URL(request.url).origin).toBe("https://api.github.com")
        const response = await fetch(
          `http://127.0.0.1:${address.port}${new URL(request.url).pathname}${new URL(request.url).search}`,
          { headers: request.headers },
        )
        return HttpClientResponse.fromWeb(request, response)
      },
      catch: (error) => error as never,
    }),
  )
  try {
    const source = await Effect.runPromise(
      make().pipe(Effect.provideService(HttpClient.HttpClient, transport)),
    )
    const pin = await Effect.runPromise(source.resolve("acme", "demo"))
    expect(pin).toEqual({ owner: "acme", repo: "demo", defaultBranch: "release/x", commitSha, treeSha })
    const files = await Effect.runPromise(source.enumerate(pin))
    expect(files).toEqual([{ path: "é.bin", sha: blobSha, size: 3, mode: "100755" }])
    expect(await Effect.runPromise(source.readBlob(pin, files[0]!))).toEqual(new Uint8Array(bytes))
    for (const [failure, code] of [
      ["private", "not_public"],
      ["rename", "not_public"],
      ["truncated", "incomplete_tree"],
      ["mode", "unsupported_mode"],
      ["tree", "identity_mismatch"],
      ["blob", "identity_mismatch"],
    ]) {
      fault = failure!
      const result: Effect.Effect<unknown, import("../worker/PublicSource.ts").PublicSourceError> =
        failure === "private" || failure === "rename"
          ? source.resolve("acme", "demo")
          : failure === "blob"
            ? source.readBlob(pin, files[0]!)
            : source.enumerate(pin)
      expect(await Effect.runPromise(Effect.flip(result))).toMatchObject({ code })
    }
    fault = ""
    const bounded = await Effect.runPromise(
      make({ ...defaultPolicy, maxBlobBytes: 2 }).pipe(
        Effect.provideService(HttpClient.HttpClient, transport),
      ),
    )
    expect(await Effect.runPromise(Effect.flip(bounded.enumerate(pin)))).toMatchObject({
      code: "blob_budget",
    })
    expect(await Effect.runPromise(Effect.flip(bounded.readBlob(pin, files[0]!)))).toMatchObject({
      code: "blob_budget",
    })
    expect(await Effect.runPromise(Effect.flip(source.resolve("..", "demo")))).toMatchObject({
      code: "invalid_repository",
    })
    for (const [policy, code] of [
      [{ ...defaultPolicy, maxPathBytes: 2 }, "path_budget"],
      [{ ...defaultPolicy, maxDescriptorBytes: 8 }, "descriptor_budget"],
    ] as const) {
      const limited = await Effect.runPromise(
        make(policy).pipe(Effect.provideService(HttpClient.HttpClient, transport)),
      )
      expect(await Effect.runPromise(Effect.flip(limited.enumerate(pin)))).toMatchObject({ code })
    }
    const nestedPin = { ...pin, treeSha: nestedSha }
    fault = "nested"
    const nestedFiles = await Effect.runPromise(source.enumerate(nestedPin))
    expect(nestedFiles.map((e) => [e.path, e.mode])).toEqual([
      ["dir/link", "120000"],
      ["dir/run", "100755"],
    ])
    for (const [failure, code] of [
      ["nested-missing", "incomplete_tree"],
      ["nested-corrupt", "identity_mismatch"],
    ]) {
      fault = failure!
      expect(await Effect.runPromise(Effect.flip(source.enumerate(nestedPin)))).toMatchObject({ code })
    }
    fault = "nested"
    const treeBound = await Effect.runPromise(
      make({ ...defaultPolicy, maxTrees: 1 }).pipe(Effect.provideService(HttpClient.HttpClient, transport)),
    )
    expect(await Effect.runPromise(Effect.flip(treeBound.enumerate(nestedPin)))).toMatchObject({
      code: "source_budget",
    })
    fault = "branch-mismatch"
    expect(await Effect.runPromise(Effect.flip(source.resolve("acme", "demo")))).toMatchObject({
      code: "invalid_identity",
    })
    fault = "explicit-empty"
    expect(
      await Effect.runPromise(Effect.flip(source.enumerate({ ...pin, treeSha: explicitEmptySha }))),
    ).toMatchObject({ code: "unsupported_empty_directory" })
    fault = "root-empty"
    expect(await Effect.runPromise(source.enumerate({ ...pin, treeSha: emptyTree }))).toEqual([])
    fault = "rate403"
    expect(await Effect.runPromise(Effect.flip(source.resolve("acme", "demo")))).toMatchObject({
      code: "upstream_rate_limited", retryable: true, retryAtMs: primaryResetMs,
      message: expect.stringContaining(new Date(primaryResetMs).toUTCString()),
    })
    for (const [condition, expectedWait] of [["secondary403", 185_000], ["deferred403", 121_000], ["rate", 60_000]] as const) {
      fault = condition
      const before = Date.now()
      const limited = await Effect.runPromise(Effect.flip(source.resolve("acme", "demo")))
      expect(limited).toMatchObject({ code: "upstream_rate_limited", retryable: true })
      expect(limited.retryAtMs!).toBeGreaterThanOrEqual(before + expectedWait)
      expect(limited.retryAtMs!).toBeLessThanOrEqual(Date.now() + expectedWait + 1000)
    }
    for (const [failure, code] of [
      ["forbidden", "upstream_forbidden"],
      ["oversized", "response_budget"],
      ["declared-oversized", "response_budget"],
    ]) {
      fault = failure!
      expect(await Effect.runPromise(Effect.flip(source.resolve("acme", "demo")))).toMatchObject({ code })
    }
    expect(seen).toContain("/repos/acme/demo/branches/release%2Fx")
    expect(seen.some((path) => path.includes("/commits/"))).toBe(false)
    expect(seen).toContain(`/repos/acme/demo/git/trees/${treeSha}?recursive=1`)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())))
  }
})
