import { Fuzz } from "@smthrs/fuzz"
import { Arbitrary, Effect, Layer, Logger, Redacted, Result, Schema, Stream } from "effect"
import { HttpClient, HttpClientResponse, HttpServerRequest } from "effect/http"
import { describe, expect, it } from "vitest"
import { GitProxy, GitRemote } from "../src/index.ts"

const executions = Number(process.env.EFFECT_FUZZ_EXECUTIONS ?? (process.env.EFFECT_FUZZ ? "800" : "200"))
const seed = Number(process.env.EFFECT_FUZZ_SEED ?? "20261122")
const silentLogger = Logger.layer([])

const pkt = (line: string): string => {
  const bytes = new TextEncoder().encode(line)
  return (bytes.length + 4).toString(16).padStart(4, "0") + line
}

describe("@smthrs/effect-code-storage comprehensive fuzz security invariants", () => {
  it("GitProxy.classify & uploadPack (unscoped & branch-scoped) block push, haves, shallow, thin-pack, filter, and credential leaks", async () => {
    const validSha = "0123456789abcdef0123456789abcdef01234567"
    const otherSha = "fedcba9876543210fedcba9876543210fedcba98"
    const arb = Arbitrary.schema(
      Schema.Struct({
        method: Schema.Literals(["GET", "POST", "PUT", "DELETE"]),
        path: Schema.Literals([
          "/repo.git/info/refs",
          "/repo.git/git-upload-pack",
          "/repo.git/git-receive-pack",
          "/repo.git/HEAD"
        ]),
        query: Schema.Literals(["", "?service=git-upload-pack", "?service=git-receive-pack"]),
        scoped: Schema.Boolean,
        bodyKind: Schema.Literals([
          "validWant",
          "unsupportedAck",
          "wrongSha",
          "hasHave",
          "hasShallow",
          "hasThinPack",
          "hasFilter",
          "corrupt",
          "badGzip"
        ]),
        gitProtocol: Schema.Literals(["", "version=2", "version=9"])
      })
    )
    const report = await Effect.runPromise(
      Fuzz.run(
        arb,
        (sample) =>
          Effect.gen(function*() {
            const { bodyKind, gitProtocol } = sample
            // Exercise both capability fixtures on an eligible route without relying on a rare combination of draws.
            const negotiation = bodyKind === "validWant" || bodyKind === "unsupportedAck"
            const { method, path, query, scoped } = negotiation
              ? { method: "POST", path: "/repo.git/git-upload-pack", query: "", scoped: true }
              : sample
            let uploadPackCalled = false
            const fakeClient = HttpClient.make((req) => {
              if (req.url.includes("git-upload-pack") && req.headers["git-protocol"] === "version=2") {
                // ls-refs response for scoped branch resolution
                const adv = `${pkt(`${validSha} refs/heads/main\n`)}0000`
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    req,
                    new Response(adv, {
                      status: 200,
                      headers: { "content-type": "application/x-git-upload-pack-result" }
                    })
                  )
                )
              }
              uploadPackCalled = true
              return Effect.succeed(HttpClientResponse.fromWeb(req, new Response("0000", { status: 200 })))
            })
            const url = `https://proxy.example${path}${query}`
            const kind = GitProxy.classify(method, url)
            if (negotiation && kind !== "upload-pack") return false
            if (path.includes("receive-pack") || query.includes("receive-pack")) {
              if (kind !== undefined) return false
            }

            let bodyText = "0000"
            if (bodyKind === "validWant") {
              bodyText = `${pkt(`want ${validSha} side-band-64k ofs-delta\n`)}0000${pkt("done\n")}`
            } else if (bodyKind === "unsupportedAck") {
              bodyText = `${pkt(`want ${validSha} multi_ack_detailed side-band-64k\n`)}0000${pkt("done\n")}`
            } else if (bodyKind === "wrongSha") {
              bodyText = `${pkt(`want ${otherSha}\n`)}0000${pkt("done\n")}`
            } else if (bodyKind === "hasHave") {
              bodyText = `${pkt(`want ${validSha}\n`)}0000${pkt(`have ${otherSha}\n`)}${pkt("done\n")}`
            } else if (bodyKind === "hasShallow") {
              bodyText = `${pkt(`want ${validSha}\n`)}${pkt(`shallow ${otherSha}\n`)}0000${pkt("done\n")}`
            } else if (bodyKind === "hasThinPack") {
              bodyText = `${pkt(`want ${validSha} thin-pack\n`)}0000${pkt("done\n")}`
            } else if (bodyKind === "hasFilter") bodyText = `${pkt(`want ${validSha} filter\n`)}0000${pkt("done\n")}`
            else if (bodyKind === "corrupt") bodyText = "zzzz-not-pktline"
            else bodyText = "not-valid-gzip"

            const headers: Record<string, string> = {}
            if (gitProtocol !== "") headers["git-protocol"] = gitProtocol
            if (bodyKind === "badGzip") headers["content-encoding"] = "gzip"

            const serverReq = HttpServerRequest.fromWeb(
              new Request(url, {
                method,
                headers,
                ...(method === "POST" || method === "PUT" ? { body: bodyText } : {})
              })
            )
            const res = yield* GitProxy.uploadPack(
              serverReq,
              {
                url: "https://git.internal/repo.git",
                authorization: Redacted.make("Bearer TOP_SECRET_GIT_TOKEN_999")
              },
              scoped ? "main" : undefined
            ).pipe(
              Effect.provide(Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, fakeClient), silentLogger))
            )

            if (kind === undefined) {
              if (uploadPackCalled || res.status !== 403) return false
            }
            if (scoped && kind === "upload-pack") {
              const allowed = gitProtocol !== "version=9" && (bodyKind === "validWant" || bodyKind === "hasHave")
              if (uploadPackCalled !== allowed || res.status !== (allowed ? 200 : 403)) return false
            }
            for (const v of Object.values(res.headers)) {
              if (String(v).includes("TOP_SECRET_GIT_TOKEN_999")) return false
            }
            if (res.body._tag === "Stream") {
              yield* Stream.runDrain(res.body.stream).pipe(Effect.ignore)
            }
            return true
          }),
        { seed, executions }
      )
    )
    const failure = Fuzz.formatReport(report)
    if (failure !== undefined) throw new Error(failure)
    expect(report._tag).toBe("Passed")
  })

  it("GitRemote.head & GitRemote.ref handle valid advertisements, status codes, and arbitrary corrupt pkt-lines without crashing", async () => {
    const validSha = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2"
    const validAdv = `${pkt("# service=git-upload-pack\n")}0000${
      pkt(`${validSha} HEAD\0symref=HEAD:refs/heads/main\n`)
    }0000`
    const validLsRefs = `${pkt(`${validSha} refs/heads/main\n`)}0000`
    const arb = Arbitrary.schema(
      Schema.Struct({
        status: Schema.Literals([200, 302, 401, 403, 404, 500, 503]),
        contentType: Schema.Literals([
          "application/x-git-upload-pack-advertisement",
          "application/x-git-upload-pack-result",
          "text/plain"
        ]),
        payloadKind: Schema.Literals(["valid", "empty", "corrupt", "random"]),
        randomStr: Schema.String.pipe(Schema.check(Schema.isMaxLength(120))),
        op: Schema.Literals(["head", "ref"])
      })
    )
    const report = await Effect.runPromise(
      Fuzz.run(
        arb,
        ({ status, contentType, payloadKind, randomStr, op }) =>
          Effect.gen(function*() {
            const payload = payloadKind === "valid"
              ? op === "head"
                ? validAdv
                : validLsRefs
              : payloadKind === "empty"
              ? "0000"
              : payloadKind === "corrupt"
              ? "zzzzbad"
              : randomStr
            const fakeClient = HttpClient.make((req) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  req,
                  new Response(payload, { status, headers: { "content-type": contentType } })
                )
              )
            )
            const eff: Effect.Effect<string | GitRemote.Head, GitRemote.GitRemoteError, HttpClient.HttpClient> =
              op === "head"
                ? GitRemote.head("https://git.example/repo.git")
                : GitRemote.ref({ url: "https://git.example/repo.git" }, "main")
            const res = yield* Effect.result(
              eff.pipe(Effect.provide(Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, fakeClient), silentLogger)))
            )
            const expectedType = `application/x-git-upload-pack-${op === "head" ? "advertisement" : "result"}`
            if (status === 200 && contentType === expectedType && payloadKind === "valid") {
              if (Result.isFailure(res)) return false
              const found = res.success
              return typeof found === "string" ? found === validSha : found.sha === validSha && found.branch === "main"
            }
            const code = status === 401 || status === 403 || status === 404
              ? "not_found"
              : status !== 200
              ? "unavailable"
              // A flush ends the listing with no such ref. Before HEAD's service line, it is out of place.
              : contentType === expectedType && op === "ref" && payload.startsWith("0000")
              ? "ref_not_found"
              : "invalid_response"
            return Result.isFailure(res) && res.failure.code === code && res.failure.status === status
          }),
        { seed: seed + 1, executions }
      )
    )
    const failure = Fuzz.formatReport(report)
    if (failure !== undefined) throw new Error(failure)
    expect(report._tag).toBe("Passed")
  })
})

import * as NodeCrypto from "node:crypto"
import { CodeStorage } from "../src/index.ts"

const testPem = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()

/** What each failing status means when Code Storage sends no code of its own (code.storage/docs/api/overview). */
const genericCodes: Readonly<Record<number, string>> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  413: "payload_too_large",
  429: "rate_limited",
  500: "internal_error",
  503: "service_unavailable"
}

const commit = {
  sha: "a".repeat(40),
  parent_shas: [],
  message: "init",
  author_name: "a",
  author_email: "a@b.c",
  date: "2026-01-01T00:00:00Z"
}

/** What each call answers when Code Storage does what it was asked. */
const answers = (repo: string, status: number): Readonly<Record<string, unknown>> => ({
  createRepo: { name: repo, created: status !== 200 },
  deleteRepo: undefined,
  pullUpstream: undefined,
  listFiles: { ref: "main", paths: ["README.md"], nextCursor: undefined },
  readFile: { bytes: new TextEncoder().encode("hello world"), blobSha: "b".repeat(40) },
  streamFile: { text: "hello world", blobSha: "b".repeat(40) },
  listCommits: { commits: [{ sha: commit.sha, parents: [], message: "init", authorName: "a", date: commit.date }] },
  listBranches: { branches: [{ name: "main", sha: commit.sha }] },
  listTags: { tags: [{ name: "v1.0.0", sha: commit.sha }] },
  createBranch: { branch: "feat", sha: commit.sha }
})

describe("@smthrs/effect-code-storage CodeStorage ES256 client fuzz invariants", () => {
  it("CodeStorage exercises createRepo, deleteRepo, pullUpstream, listFiles, readFile, streamFile, listCommits, listBranches, listTags, createBranch, gitRemote & error mapping", async () => {
    const arb = Arbitrary.schema(
      Schema.Struct({
        op: Schema.Literals([
          "createRepo",
          "deleteRepo",
          "pullUpstream",
          "listFiles",
          "readFile",
          "streamFile",
          "listCommits",
          "listBranches",
          "listTags",
          "createBranch",
          "gitRemote"
        ]),
        status: Schema.Literals([200, 201, 204, 400, 401, 403, 404, 409, 413, 429, 500, 503]),
        retryAfter: Schema.Literals(["", "5", "Thu, 01 Jan 1970 00:00:00 GMT", "bad"]),
        problem: Schema.Literals(["", "repository_not_found", "ref_guard_failed", "made_up"]),
        repo: Schema.Literals(["org/alpha", "org/beta"])
      })
    )
    const report = await Effect.runPromise(
      Fuzz.run(
        arb,
        ({ op, status, retryAfter, problem, repo }) =>
          Effect.gen(function*() {
            let sawBearer = false
            const fakeHttp = HttpClient.make((req) => {
              const auth = req.headers["authorization"] ?? ""
              if (auth.startsWith("Bearer ")) sawBearer = true
              const headers: Record<string, string> = { "content-type": "application/json" }
              if (retryAfter !== "") headers["retry-after"] = retryAfter
              if (status >= 400) {
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    req,
                    new Response(problem === "" ? "" : JSON.stringify({ code: problem, error: "fail" }), {
                      status,
                      headers
                    })
                  )
                )
              }
              if (op === "createRepo") {
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    req,
                    new Response(JSON.stringify({ repo_name: repo }), {
                      status: status === 204 ? 201 : status,
                      headers
                    })
                  )
                )
              }
              if (op === "deleteRepo" || op === "pullUpstream") {
                return Effect.succeed(HttpClientResponse.fromWeb(req, new Response(null, { status: 204 })))
              }
              if (op === "listFiles") {
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    req,
                    new Response(
                      JSON.stringify({
                        ref: "main",
                        paths: ["README.md"],
                        entries: [{ path: "README.md", type: "blob", mode: "100644" }],
                        has_more: false
                      }),
                      { status: 200, headers }
                    )
                  )
                )
              }
              if (op === "readFile" || op === "streamFile") {
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    req,
                    new Response("hello world", { status: 200, headers: { "x-blob-sha": "b".repeat(40) } })
                  )
                )
              }
              if (op === "listCommits") {
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    req,
                    new Response(
                      JSON.stringify({
                        commits: [commit],
                        has_more: false
                      }),
                      { status: 200, headers }
                    )
                  )
                )
              }
              if (op === "listBranches") {
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    req,
                    new Response(
                      JSON.stringify({
                        branches: [{ name: "main", head_sha: "a".repeat(40), created_at: "2026-01-01T00:00:00Z" }],
                        has_more: false
                      }),
                      { status: 200, headers }
                    )
                  )
                )
              }
              if (op === "listTags") {
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    req,
                    new Response(
                      JSON.stringify({
                        tags: [{ name: "v1.0.0", sha: "a".repeat(40) }],
                        has_more: false
                      }),
                      { status: 200, headers }
                    )
                  )
                )
              }
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  req,
                  new Response(JSON.stringify({ target_branch: "feat", commit_sha: "a".repeat(40) }), {
                    status: 200,
                    headers
                  })
                )
              )
            })

            const layer = CodeStorage.CodeStorage.layer({
              org: "acme",
              key: Redacted.make(testPem),
              apiUrl: "https://api.code.storage",
              gitUrl: "https://git.staging.code.storage"
            }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttp)))

            const program = Effect.gen(function*() {
              const cs = yield* CodeStorage.CodeStorage
              if (op === "gitRemote") {
                const remote = yield* cs.gitRemote(repo)
                return remote.url === `https://git.staging.code.storage/${repo}.git` &&
                  remote.authorization !== undefined
              }
              const call: Effect.Effect<unknown, CodeStorage.CodeStorageError> = op === "createRepo"
                ? cs.createRepo({ name: repo, defaultBranch: "main" })
                : op === "deleteRepo"
                ? cs.deleteRepo(repo)
                : op === "pullUpstream"
                ? cs.pullUpstream(repo)
                : op === "listFiles"
                ? cs.listFiles(repo, { ref: "main", recursive: true })
                : op === "readFile"
                ? cs.readFile(repo, { path: "README.md", maxBytes: 1024 })
                : op === "streamFile"
                ? cs.streamFile(repo, { path: "README.md" }).pipe(
                  Effect.flatMap(({ blobSha, stream }) =>
                    Effect.map(Stream.mkString(Stream.decodeText(stream)), (text) => ({ text, blobSha }))
                  )
                )
                : op === "listCommits"
                ? cs.listCommits(repo, { ref: "main", limit: 10 })
                : op === "listBranches"
                ? cs.listBranches(repo, { limit: 10 })
                : op === "listTags"
                ? cs.listTags(repo, { limit: 10 })
                : cs.createBranch(repo, { branch: "feat", from: "main" })

              const res = yield* Effect.result(call)
              if (!sawBearer) return false
              if (status < 400) {
                if (Result.isFailure(res)) return false
                expect(res.success).toEqual(
                  typeof res.success === "object" ? expect.objectContaining(answers(repo, status)[op]) : undefined
                )
                return true
              }
              if (Result.isSuccess(res)) return false
              const code = problem === "repository_not_found"
                ? problem
                : problem === "ref_guard_failed"
                ? "conflict"
                : genericCodes[status]
              return res.failure.code === code &&
                res.failure.status === status &&
                res.failure.unknownCode === (problem === "made_up" ? problem : undefined) &&
                res.failure.operation === (op === "streamFile" ? "readFile" : op) &&
                res.failure.retryAfterMillis ===
                  (retryAfter === "5" ? 5_000 : retryAfter.endsWith("GMT") ? 0 : undefined)
            })

            return yield* program.pipe(Effect.provide(Layer.merge(layer, silentLogger)))
          }),
        { seed: seed + 10, executions: Math.min(executions, 120) }
      )
    )
    const failure = Fuzz.formatReport(report)
    if (failure !== undefined) throw new Error(failure)
    expect(report._tag).toBe("Passed")
  })
})
