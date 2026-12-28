import { ConfigProvider, Effect, Layer, Schedule, type Scope, Stream } from "effect"
import { FetchHttpClient, type HttpClient, HttpServerRequest, HttpServerResponse } from "effect/http"
import { describe, expect, test } from "vitest"
import { CodeStorage, GitProxy, GitRemote } from "../src/index.ts"

// The real services. GitHub's smart HTTP needs no credential, so its check runs whenever github.com answers. The Code
// Storage round trip needs an organization: CODE_STORAGE_ORG and CODE_STORAGE_KEY (and optionally
// CODE_STORAGE_API_URL). Each skips, saying what is missing, only when that service or credential is absent. A Code
// Storage test makes its own repository, under a name no other run has, and deletes it however the test ends.

const REMOTE = "https://github.com/octocat/Spoon-Knife.git"

const githubUp = await fetch(`${REMOTE}/info/refs?service=git-upload-pack`, { signal: AbortSignal.timeout(5_000) })
  .then(
    () => true,
    (error: unknown) => {
      console.warn(`The live GitHub check is skipped: github.com did not answer (${(error as Error).name}).`)
      return false
    }
  )

const missing = ["CODE_STORAGE_ORG", "CODE_STORAGE_KEY"].filter((name) => process.env[name] === undefined)
if (missing.length > 0) console.warn(`The live Code Storage round trip is skipped: ${missing.join(" and ")} unset.`)

/** A mirror of {@link REMOTE} that has synced, and its newest commit. It is deleted when the scope closes. */
const mirror = (head: GitRemote.Head) =>
  Effect.gen(function*() {
    const client = yield* CodeStorage.CodeStorage
    const name = `smthrs-live/${crypto.randomUUID()}`
    yield* Effect.acquireRelease(
      client.createRepo({ name, defaultBranch: head.branch, github: { owner: "octocat", name: "Spoon-Knife" } }),
      () => Effect.orDie(client.deleteRepo(name))
    )
    yield* client.pullUpstream(name).pipe(
      Effect.catchIf((error) => error.code === "sync_in_progress", () => Effect.void)
    )
    const commits = yield* client.listCommits(name, { ref: head.branch, limit: 2 }).pipe(
      Effect.retry({
        while: (error) => error.code === "sync_in_progress",
        schedule: Schedule.spaced("2 seconds"),
        times: 60
      })
    )
    return { client, name, commits }
  })

const run = <A, E>(program: Effect.Effect<A, E, CodeStorage.CodeStorage | HttpClient.HttpClient | Scope.Scope>) =>
  Effect.runPromise(program.pipe(
    Effect.scoped,
    Effect.provide(Layer.provideMerge(CodeStorage.CodeStorage.layerConfig, FetchHttpClient.layer)),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv()))
  ))

const pkt = (line: string) => (line.length + 4).toString(16).padStart(4, "0") + line

describe("live", () => {
  test.skipIf(!githubUp)("reads a public GitHub repository's HEAD with no credential", async () => {
    const head = await Effect.runPromise(GitRemote.head(REMOTE).pipe(Effect.provide(FetchHttpClient.layer)))
    expect(head.branch).toBe("main")
    expect(head.sha).toMatch(/^[0-9a-f]{40}$/)
  })

  test.skipIf(missing.length > 0 || !githubUp)(
    "mirrors a public GitHub repository, waits for its sync, then lists and reads it, and lists its branches and tags",
    async () => {
      const program = Effect.gen(function*() {
        const head = yield* GitRemote.head(REMOTE)
        const { client, name, commits } = yield* mirror(head)
        const files = yield* client.listFiles(name, { ref: commits.commits[0]!.sha, recursive: true })
        const readme = yield* client.readFile(name, {
          path: "README.md",
          ref: commits.commits[0]!.sha,
          maxBytes: 512 * 1024
        })
        const branches = yield* client.listBranches(name, { limit: 100 })
        const tags = yield* client.listTags(name, { limit: 100 })
        return {
          head,
          sha: commits.commits[0]!.sha,
          paths: files.paths,
          readme: new TextDecoder().decode(readme.bytes),
          branches: branches.branches,
          tags: tags.tags
        }
      })
      const result = await run(program)
      expect(result.sha).toBe(result.head.sha)
      expect(result.paths).toContain("README.md")
      expect(result.readme.length).toBeGreaterThan(0)
      // The mirror carries every branch, the default one at the head GitHub reported.
      expect(result.branches.find((branch) => branch.name === result.head.branch)?.sha).toBe(result.head.sha)
      expect(result.branches.length).toBeGreaterThan(1)
      expect(result.tags.every((tag) => /^[0-9a-f]{40}$/.test(tag.sha))).toBe(true)
    },
    180_000
  )

  test.skipIf(missing.length > 0 || !githubUp)(
    "guards a branch by its tip, streams a file from an ephemeral branch, and fetches only what is new",
    async () => {
      await run(Effect.gen(function*() {
        const head = yield* GitRemote.head(REMOTE)
        const { client, name, commits } = yield* mirror(head)
        const [newest, older] = commits.commits.map((commit) => commit.sha) as [string, string]
        const tipOf = (branch: string) =>
          Effect.flatMap(client.gitRemote(name), (upstream) => GitRemote.ref(upstream, branch))
        const conflict = (options: CodeStorage.CreateBranchOptions) =>
          Effect.map(Effect.flip(client.createBranch(name, options)), (error) => expect(error.code).toBe("conflict"))

        // `newest` descends from `older`, the case where a create with no guard would move the branch and succeed.
        expect(yield* client.createBranch(name, { branch: "live", from: older })).toEqual({
          branch: "live",
          sha: older
        })
        yield* conflict({ branch: "live", from: newest })
        yield* conflict({ branch: "live", from: newest, force: true, expectedSha: newest })
        expect(yield* tipOf("live")).toBe(older)
        yield* client.createBranch(name, { branch: "live", from: newest, expectedSha: older })
        expect(yield* tipOf("live")).toBe(newest)

        // A guest that was served `older` and now wants `newest`: the upstream must take the have, and pack the rest.
        const upstream = yield* client.gitRemote(name)
        const pack = (haves: ReadonlyArray<string>) =>
          Effect.gen(function*() {
            const body = pkt(`want ${newest} multi_ack_detailed side-band-64k ofs-delta\n`) + "0000" +
              haves.map((sha) => pkt(`have ${sha}\n`)).join("") + pkt("done\n")
            const request = new Request("http://guest/r/git-upload-pack", { method: "POST", body })
            const response = yield* GitProxy.uploadPack(HttpServerRequest.fromWeb(request), upstream, "live", {
              servedTips: [older]
            })
            expect(response.status).toBe(200)
            return new Uint8Array(yield* Effect.promise(() => HttpServerResponse.toWeb(response).arrayBuffer()))
          })
        const whole = yield* pack([])
        const incremental = yield* pack([older])
        expect(new TextDecoder().decode(incremental.slice(0, 200))).toContain(`ACK ${older}`)
        expect(incremental.length).toBeLessThan(whole.length)

        yield* client.createBranch(name, { branch: "draft", from: newest, namespace: "ephemeral" })
        const file = yield* client.streamFile(name, { path: "README.md", ref: "draft", namespace: "ephemeral" })
        expect((yield* Stream.mkString(Stream.decodeText(file.stream))).length).toBeGreaterThan(0)
      }))
    },
    180_000
  )
})
