import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test, type TestContext } from "node:test"
import { affected, cursor, drain, enqueue, exclusive, type Job, order, retry, stacks } from "../rollout/delivery.ts"
import { deploy, type Lease, type Production, reconcile, Rejected } from "../rollout/production.ts"
import {
  approved,
  branch,
  draft,
  manifest,
  nextCandidate,
  prepareCandidate,
  propose,
  review
} from "../rollout/proposal.ts"
import { assertHistory, fetchMain, git, github, publication, publish, repo } from "../rollout/source.ts"

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "main-delivery-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const sha = "a".repeat(40)
const job: Job = { target: "mvp", sha, version: "" }
const hour = 60 * 60_000
const release: Job = { ...job, target: "npm", version: "1.0.0-rc.29" }
const host = (probe: Lease["probe"]): Production => ({
  fablePassed: async () => false,
  withLease: async (_, work) =>
    work({
      probe,
      environment: async () => ({ ALCHEMY_STAGE: "test", DOCS_REDIRECT_ZONE: "example.org" }),
      worker: async () => {
        throw new Error("No qualified artifact")
      }
    })
})

test("main delivery selects docs, Flows, CI and all eleven production stacks", () => {
  assert.deepEqual(affected(["apps/site/docs/app/pages/guide.md"]), ["mvp", "factory"])
  assert.deepEqual(affected(["apps/patterns-site/build.mjs"]), ["flows"])
  assert.deepEqual(affected(["apps/mvp/worker/ci/Dispatch.vibe"]), ["mvp"])
  assert.deepEqual(affected(["apps/ci-site/ops/worker.ts"]), ["ci", "observer"])
  assert.deepEqual(affected(["pnpm-lock.yaml"]), order)
  assert.deepEqual(affected([".github/pull_request_template.md"]), [])
  assert.equal(order.length, 11)
  for (const name of order) assert.ok(affected([stacks[name] + "/alchemy.run.ts"]).includes(name))
})

test("ordinary merges and version bumps cannot deploy, forks and rewound main are refused", (t) => {
  const dir = fixture(t)
  git(dir, "init", "-b", "main")
  git(dir, "config", "user.name", "Delivery test")
  git(dir, "config", "user.email", "test@example.org")
  git(dir, "remote", "add", "origin", "https://github.com/fork/smithers")
  assert.throws(() => fetchMain(dir), /canonical/)
  mkdirSync(join(dir, "packages/ci"), { recursive: true })
  const commit = (version: string, description: string) => {
    writeFileSync(join(dir, "packages/ci/package.json"), JSON.stringify({ version, description }))
    git(dir, "add", ".")
    git(dir, "-c", "commit.gpgsign=false", "commit", "-m", description)
    return git(dir, "rev-parse", "HEAD")
  }
  const base = commit("1.0.0-rc.28", "baseline")
  const ordinary = commit("1.0.0-rc.28", "ordinary merge")
  const first = commit("1.0.0-rc.29", "rc")
  const second = commit("1.0.0", "stable")
  for (const tip of [base, ordinary, first, second]) {
    assert.equal(approved(dir, base, tip, () => assert.fail("No deployment PR")), undefined)
  }
  assert.throws(() => assertHistory(dir, second, base), /diverged/)
  assert.throws(() => assertHistory(dir, "HEAD", second))
})

test("only RC versions can be planned and published, unused RC.29 is preserved", async () => {
  const tags = "abc\trefs/tags/v1.0.0-rc.28"
  assert.equal(nextCandidate(release.version, tags), release.version)
  assert.equal(nextCandidate(release.version, tags + "\ndef\trefs/tags/v1.0.0-rc.29"), "1.0.0-rc.30")
  for (const version of ["1.0.0", "1.0.1", "1.0.0-beta.1", "1.0.0-rc.01"]) {
    assert.throws(() => nextCandidate(version, tags))
    await assert.rejects(
      publish({ ...release, version }, {
        lookup: () => assert.fail(),
        cut: async () => assert.fail(),
        published: () => assert.fail()
      }),
      /Only release candidates/
    )
  }
})

test("deployment PR creation, refresh and squash merge gate one exact Git tree", async (t) => {
  const dir = fixture(t)
  const origin = join(dir, "remote")
  const root = join(dir, "controller")
  git(dir, "init", "--bare", origin)
  git(dir, "init", "-b", "main", root)
  git(root, "remote", "add", "origin", origin)
  const env = {
    GIT_AUTHOR_NAME: "Delivery test",
    GIT_AUTHOR_EMAIL: "test@example.org",
    GIT_COMMITTER_NAME: "Delivery test",
    GIT_COMMITTER_EMAIL: "test@example.org"
  }
  for (const [key, value] of Object.entries(env)) setIdentity(key, value)
  function setIdentity(key: string, value: string) {
    const prior = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (prior === undefined) delete process.env[key]
      else process.env[key] = prior
    })
  }
  const commit = (message: string) => {
    git(root, "add", ".")
    git(root, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", message)
    return git(root, "rev-parse", "HEAD")
  }
  const base = commit("baseline")
  mkdirSync(join(root, "apps/patterns-site"), { recursive: true })
  const file = join(root, "apps/patterns-site/worker.ts")
  writeFileSync(file, "one")
  const first = commit("ordinary change")
  const ref = "refs/heads/" + branch(base)
  const head = () => git(root, "ls-remote", "origin", ref).split("\t")[0]!
  const requests: string[] = []
  let open: { number: number; body: string; state: string } | undefined
  function request(path: string, ...flags: string[]) {
    if (path.startsWith("pulls?")) return open ? [open] : []
    requests.push(path)
    open = { number: 42, body: flags.find((v) => v.startsWith("body="))!, state: "open" }
    return open
  }
  await review(root, dir, propose(root, base, first)!, request)
  await review(root, dir, propose(root, base, first)!, request)
  assert.deepEqual(requests, ["pulls"])
  const old = head()
  writeFileSync(file, "two")
  const source = commit("new change before review")
  const plan = propose(root, base, source)!
  assert.deepEqual(plan, { base, source, targets: ["flows"], npm: null })
  await review(root, dir, plan, request)
  assert.deepEqual(requests, ["pulls", "pulls/42"])
  const reviewed = head()
  git(root, "fetch", "origin", ref)
  git(root, "merge-base", "--is-ancestor", old, reviewed)
  git(root, "checkout", reviewed, "--", manifest)
  const sha = commit("release: deploy flows")
  const pr = {
    merged_at: "2026-12-19",
    merge_commit_sha: sha,
    head: { ref: branch(base), sha: reviewed, repo: { full_name: repo } },
    base: { ref: "main", repo: { full_name: repo } }
  }
  assert.equal(approved(root, base, sha, () => []), undefined)
  assert.equal(approved(root, base, sha, () => [{ ...pr, merged_at: null }]), undefined)
  assert.equal(approved(root, base, sha, () => [{ ...pr, head: { ...pr.head, sha: old } }]), undefined)
  assert.equal(approved(root, base, sha, () => [{ ...pr, head: { ...pr.head, repo: null } }]), undefined)
  assert.deepEqual(approved(root, base, sha, () => [pr]), { sha, jobs: [{ sha, target: "flows", version: "" }] })
  assert.equal(propose(root, sha, sha), undefined)
  // Versioning is authorized by the reviewed deployment commit, not the source PR.
  mkdirSync(join(root, "packages/ci"), { recursive: true })
  writeFileSync(join(root, "packages/ci/package.json"), JSON.stringify({ version: release.version }))
  const packageSource = commit("change packages")
  const cut = propose(root, sha, packageSource)!
  assert.equal(cut.npm, release.version)
  writeFileSync(join(root, manifest), JSON.stringify(cut))
  const packageHead = commit("release: deploy packages")
  git(root, "push", "origin", packageHead + ":refs/heads/" + branch(sha))
  const packagePR = { ...pr, merge_commit_sha: packageHead, head: { ...pr.head, ref: branch(sha), sha: packageHead } }
  assert.deepEqual(approved(root, sha, packageHead, () => [packagePR])?.jobs.at(-1), { ...release, sha: packageHead })
  assert.equal(approved(root, packageHead, packageHead, () => [packagePR]), undefined)
})

test("Smithers SQLite restart reconciles a lost acknowledgement without republishing", async (t) => {
  const root = fixture(t)
  const writes: string[] = []
  let lost = true
  const apply = (item: Job) =>
    reconcile(item, host(async () => writes.includes(item.target) ? "verified" : "safe"), async () => {
      writes.push(item.target)
      if (item.target === "flows" && lost) {
        lost = false
        throw new Error("Lost acknowledgement")
      }
    })
  await exclusive(root, async (db) => {
    enqueue(db, sha, [job, { ...job, target: "flows" }, { ...job, target: "redirects" }])
    await assert.rejects(exclusive(root, async () => {}), /locked/)
    const results = await drain(root, db, apply)
    assert.deepEqual(results.map((r) => r.status), ["verified", "failed"])
    assert.deepEqual(writes, ["mvp", "flows"])
  })
  await exclusive(root, async (db) => {
    assert.equal(cursor(db), sha)
    const results = await drain(root, db, apply, Date.now() + hour)
    assert.deepEqual(results.map((r) => r.status), ["verified", "verified"])
    assert.deepEqual(writes, ["mvp", "flows", "redirects"])
    assert.deepEqual(await drain(root, db, apply, Date.now() + hour), [])
  })
})

test("a crash after claiming a job, an unknown provider result and a pending release remain durable", async (t) => {
  const root = fixture(t)
  await exclusive(root, async (db) => {
    enqueue(db, sha, [job, release])
    db.exec("UPDATE jobs SET attempts=1,status='running' WHERE target='mvp'")
  })
  await exclusive(root, async (db) => {
    const second = "b".repeat(40)
    enqueue(db, second, [{ ...release, sha: second, version: "1.2.0" }])
    let writes = 0
    const results = await drain(root, db, async (item) =>
      item.target === "npm" ?
        "pending" :
        reconcile(item, host(async () => "unknown"), async () => {
          writes++
        }))
    assert.equal(writes, 0)
    assert.deepEqual(results.map((r) => r.status), ["failed", "pending"])
    assert.deepEqual(
      (await drain(root, db, async () => "verified", Date.now() + hour)).map((r) => r.sha),
      [sha, sha, second]
    )
  })
})

test("release retries observe an annotated tag, never move or recreate it", async (t) => {
  const dir = fixture(t)
  const repo = join(dir, "origin")
  git(dir, "init", "--bare", repo)
  git(dir, "init", "-b", "main")
  git(dir, "remote", "add", "origin", repo)
  git(dir, "config", "user.name", "Delivery test")
  git(dir, "config", "user.email", "test@example.org")
  git(dir, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "release")
  const head = git(dir, "rev-parse", "HEAD")
  let cuts = 0
  const publisher = github(dir, head, async (tag) => {
    cuts++
    git(dir, "-c", "tag.gpgsign=false", "tag", "-a", tag, "-m", "test", head)
    git(dir, "push", "origin", "refs/tags/" + tag)
  })
  const attempt = () => publish({ ...release, sha: head }, { ...publisher, published: () => "pending" })
  assert.equal(await attempt(), "pending")
  assert.equal(await attempt(), "pending")
  await assert.rejects(publish(release, publisher), /does not identify/)
  assert.equal(cuts, 1)
})

test("Release requires a successful run and publish receipt for that exact SHA and tag", () => {
  const run = { id: 17, head_branch: "v1.0.0-rc.29", head_sha: sha, event: "push", conclusion: "success" }
  const check = (changes: object, receipt: boolean) =>
    publication(sha, "v1.0.0-rc.29", (path) =>
      path.endsWith("/artifacts")
        ? { artifacts: receipt ? [{ name: "release-publish-receipt-17" }] : [] }
        : { workflow_runs: [{ ...run, ...changes }] })
  assert.equal(check({}, true), "verified")
  assert.equal(check({ head_sha: "wrong" }, true), "pending")
  assert.equal(check({ head_branch: "main" }, true), "pending")
  assert.equal(check({ conclusion: null }, false), "pending")
  assert.throws(() => check({ event: "workflow_dispatch" }, false), /receipt/)
  assert.throws(() => check({ conclusion: "failure" }, true), /receipt/)
})

test("production recipes plan before publish, preserve mvp rollback and refuse an unqualified Worker", async (t) => {
  const dir = fixture(t)
  const calls: string[] = []
  await host(async () => "safe").withLease(job, async (lease) => {
    for (const target of order) {
      const run = () =>
        deploy(dir, { ...job, target }, lease, async (_, args) => {
          calls.push(args.join(" "))
          return "worker bundle"
        })
      if (target === "bugs") await assert.rejects(run(), /qualified/)
      else await run()
    }
    return "verified"
  })
  assert.ok(calls.includes("pnpm exec smthrs flow start rollout --wait"))
  assert.ok(calls.includes("node scripts/probe.mjs"))
  assert.equal(calls.filter((c) => c.endsWith("--dry-run")).length, 6)
  assert.equal(calls.filter((c) => c.endsWith("test --yes")).length, 6)
})

test("a newer fix replaces a failed desired deployment and runs before the waiting redirect", async (t) => {
  const root = fixture(t)
  await exclusive(root, async (db) => {
    enqueue(db, sha, [job, { ...job, target: "redirects" }])
    await drain(root, db, async () => {
      throw new Error("bad build")
    })
    const second = "b".repeat(40)
    enqueue(db, second, [{ ...job, sha: second }])
    const results = await drain(root, db, async () => "verified")
    assert.deepEqual(results.map(({ target, sha }) => [target, sha]), [["mvp", second], ["redirects", sha]])
  })
})

test("a revision production rejected is never applied again until a newer one or a person's retry", async (t) => {
  const root = fixture(t)
  await exclusive(root, async (db) => {
    const second = "b".repeat(40), applied: string[] = []
    const reject = async (item: Job) => {
      applied.push(item.target + ":" + item.sha[0])
      return item.target === "mvp" && item.sha === sha ? "rejected" as const : "verified" as const
    }
    const pass = async (hours: number) =>
      (await drain(root, db, reject, Date.now() + hours * hour)).map((r) => r.target + ":" + r.status)
    enqueue(db, sha, [job, { ...job, target: "redirects" }])
    assert.deepEqual(await pass(0), ["mvp:rejected"])
    // Days of passes neither redeploy it nor release the redirect that needs it, and every pass still reports it.
    for (const later of [1, 24, 240]) assert.deepEqual(await pass(later), ["mvp:rejected"])
    assert.deepEqual(applied, ["mvp:a"])
    retry(db, "mvp")
    assert.deepEqual(await pass(240), ["mvp:rejected"])
    assert.deepEqual(applied, ["mvp:a", "mvp:a"])
    enqueue(db, second, [{ ...job, sha: second }])
    assert.deepEqual(await pass(240), ["mvp:verified", "redirects:verified"])
    assert.throws(() => retry(db, "mvp"), /No rejected or failed delivery/)
  })
})

test("a failing delivery waits longer after each failure and starts over after a success", async (t) => {
  const root = fixture(t)
  await exclusive(root, async (db) => {
    let attempts = 0, clock = Date.now()
    enqueue(db, sha, [job])
    const minute = async (outcome: "failed" | "pending") => {
      const before = attempts
      await drain(root, db, async () => {
        attempts++
        if (outcome === "failed") throw new Error("provider down")
        return "pending"
      }, clock)
      clock += 60_000
      return attempts > before
    }
    const tried: number[] = []
    for (let i = 0; i < 60; i++) if (await minute("failed")) tried.push(i)
    assert.deepEqual(tried, [0, 1, 3, 7, 15, 30, 45])
    // Waiting on an outside result is not a failure: it is asked again every pass.
    clock += hour
    assert.deepEqual([await minute("pending"), await minute("pending"), await minute("failed")], [true, true, true])
    assert.equal(await minute("failed"), true)
  })
})

test("a delivery that keeps failing stops after an hour, and every pass until then reports it", async (t) => {
  const root = fixture(t)
  await exclusive(root, async (db) => {
    let attempts = 0, clock = Date.now()
    const seen = new Map<string, number>()
    enqueue(db, sha, [job])
    const pass = async () => {
      const [result] = await drain(root, db, async () => {
        attempts++
        throw new Error("the deploy command failed")
      }, clock)
      clock += 60_000
      return result!.status
    }
    for (let i = 0; i < 180; i++) {
      const status = await pass()
      seen.set(status, (seen.get(status) ?? 0) + 1)
    }
    // Eight deploys in the first hour and none in the two after it.
    assert.equal(attempts, 8)
    assert.deepEqual([...seen], [["failed", 60], ["rejected", 120]])
    retry(db, "mvp")
    assert.equal(await pass(), "failed")
    assert.equal(attempts, 9)
  })
})

test("a controller that dies while it deploys counts as a failure", async (t) => {
  const root = fixture(t)
  await exclusive(root, async (db) => {
    // What a dead controller leaves behind: a job it claimed and never finished.
    const died = (failures: number) =>
      db.prepare("UPDATE jobs SET status='running',failures=?,retry_at=0 WHERE target='mvp'").run(failures)
    const claimed: unknown[] = []
    const apply = async () => {
      claimed.push(db.prepare("SELECT failures FROM jobs WHERE target='mvp'").get()?.failures)
      return "verified" as const
    }
    enqueue(db, sha, [job])
    died(7)
    assert.deepEqual((await drain(root, db, apply)).map((r) => r.status), ["rejected"])
    assert.deepEqual(claimed, [])
    died(6)
    assert.deepEqual((await drain(root, db, apply)).map((r) => r.status), ["verified"])
    // Counted when it is claimed, so the count survives if this controller dies too.
    assert.deepEqual(claimed, [7])
  })
})

test("a queue written before failures were counted keeps its jobs", async (t) => {
  const root = fixture(t)
  const old = new DatabaseSync(join(root, "delivery.db"))
  old.exec(`CREATE TABLE jobs (target TEXT NOT NULL, sha TEXT NOT NULL, version TEXT NOT NULL,
    attempts INTEGER DEFAULT 0, status TEXT DEFAULT 'queued', PRIMARY KEY(target,sha))`)
  old.prepare("INSERT INTO jobs VALUES('mvp',?,'',3,'failed')").run(sha)
  old.close()
  for (let pass = 0; pass < 2; pass++) {
    await exclusive(root, async (db) => {
      const results = await drain(root, db, async () => "verified")
      assert.deepEqual(results.map((r) => r.status), pass === 0 ? ["verified"] : [])
    })
  }
})

test("the app is rejected only when this rollout's own checks failed and it went back", async (t) => {
  const root = fixture(t)
  const receipts = join(root, "receipt.json")
  const attempt = (receipt: object | undefined) =>
    host(async () => "safe").withLease(job, async (lease) => {
      rmSync(receipts, { force: true })
      await deploy(root, job, lease, async (_, args) => {
        if (!args.includes("rollout")) return ""
        if (receipt) {
          writeFileSync(receipts, JSON.stringify({ startedAt: new Date(Date.now() + 1).toISOString(), ...receipt }))
        }
        throw new Error("Delivery command failed")
      }, receipts)
      return "verified"
    })
  const failed = [{ name: "deploy-smoke", status: "failed" }]
  await assert.rejects(attempt({ status: "rolled-back", checks: failed }), Rejected)
  await assert.rejects(attempt({ status: "rollback-failed", checks: failed }), Rejected)
  for (
    const other of [
      undefined, // it never started
      { status: "rolled-back", checks: [] }, // the deploy command failed, or an earlier run was interrupted
      { status: "rolled-back", checks: failed, startedAt: "2026-01-01T00:00:00.000Z" }, // another revision's
      { status: "refused", checks: [] }
    ]
  ) {
    await assert.rejects(attempt(other), (error) => !(error instanceof Rejected))
  }
})

test("the retry command queues a rejected target again and refuses one with nothing to retry", async (t) => {
  const state = realpathSync(fixture(t)), cwd = realpathSync(fixture(t))
  await exclusive(state, async (db) => {
    enqueue(db, sha, [job])
    await drain(state, db, async () => "rejected")
  })
  const command = (target: string) =>
    spawnSync(process.execPath, [
      "--import",
      import.meta.resolve("vibelang/register"),
      join(import.meta.dirname, "../rollout/main.ts"),
      "retry",
      state,
      target
    ], { cwd, encoding: "utf8" })
  assert.equal(command("flows").status, 1)
  const queued = command("mvp")
  assert.equal(queued.status, 0, queued.stderr)
  assert.match(queued.stdout, /Queued mvp again/)
  await exclusive(state, async (db) => {
    assert.deepEqual((await drain(state, db, async () => "verified")).map((r) => r.target), ["mvp"])
  })
})

test("draft review opens one GitHub PR without a host, delivery cursor change or tag", async (t) => {
  const state = fixture(t)
  const root = join(state, "source")
  const remote = join(state, "remote")
  git(state, "init", "--bare", remote)
  git(state, "init", "-b", "main", root)
  git(root, "config", "user.name", "Smithers publisher")
  git(root, "config", "user.email", "publisher@example.org")
  git(root, "remote", "add", "origin", remote)
  function commit(name: string) {
    git(root, "add", ".")
    git(root, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", name)
    git(root, "push", "origin", "HEAD:refs/heads/main")
    return git(root, "rev-parse", "HEAD")
  }
  // Use the actual source allowlist so draft creation exercises the same Git staging rules as main.
  copyFileSync(new URL("../../../.gitignore", import.meta.url), join(root, ".gitignore"))
  const base = commit("baseline")
  mkdirSync(join(root, "apps/mvp"), { recursive: true })
  const app = join(root, "apps/mvp/README.md")
  writeFileSync(app, "docs")
  const source = commit("docs")
  let pr: { number: number; state: string; draft: boolean; body: string } | undefined
  let writes = 0
  const request = (path: string, ...args: string[]) => {
    if (path.startsWith("pulls?")) return pr ? [pr] : []
    assert.equal(path, "pulls")
    assert.ok(args.includes("draft=true"))
    writes++
    pr = { number: 13, state: "open", draft: true, body: args.find((arg) => arg.startsWith("body="))! }
    return pr
  }
  await exclusive(state, async (db) => {
    enqueue(db, base, [])
    const attempt = () => draft(root, state, base, source, db, request)
    assert.deepEqual(await attempt(), { action: "opened", number: 13 })
    assert.equal(await attempt(), "current")
    assert.ok(pr)
    pr.draft = false
    assert.equal(await attempt(), "in-review")
    pr.state = "closed"
    assert.equal(await attempt(), "held")
    assert.equal(writes, 1)
    assert.equal(cursor(db), base)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n, 0)
    assert.equal(git(root, "ls-remote", "--tags", "origin"), "")
    const ref = "refs/heads/" + branch(base)
    git(root, "fetch", "origin", ref)
    assert.equal(git(root, "show", "-s", "--format=%ae", "FETCH_HEAD"), "publisher@example.org")
    git(root, "checkout", "FETCH_HEAD", "--", manifest)
    const merged = commit("release: deploy mvp")
    const linked = {
      merged_at: "2026-12-19",
      merge_commit_sha: merged,
      head: { ref: branch(base), sha: git(root, "rev-parse", "FETCH_HEAD"), repo: { full_name: repo } },
      base: { ref: "main", repo: { full_name: repo } }
    }
    assert.equal(await draft(root, state, base, merged, db, () => [linked]), "awaiting-delivery")
    assert.equal(cursor(db), base)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM jobs").get()?.n, 0)
    mkdirSync(join(root, "packages/ci"), { recursive: true })
    writeFileSync(join(root, "packages/ci/package.json"), JSON.stringify({ version: release.version }))
    const changed = commit("change package")
    enqueue(db, merged, [{ ...release, sha: merged }])
    assert.equal(await draft(root, state, merged, changed, db, request), "awaiting-release")
    const plan = propose(root, merged, changed)!
    const calls: string[][] = []
    const run = async (_: string, args: string[]) => {
      calls.push(args)
      return ""
    }
    await prepareCandidate(root, plan, true, run)
    assert.ok(calls.some((a) => a[1]?.endsWith("set-release-version.mjs") && a.includes("--check")))
    assert.ok(calls.some((a) => a[1]?.endsWith("generate-changelog.mjs") && a.includes("--check")))
    assert.ok(!calls.some((a) => a[1]?.endsWith("cut-release.mjs")))
    await prepareCandidate(root, { ...plan, npm: "1.0.0-rc.30" }, true, run)
    assert.deepEqual(calls.at(-1), ["node", ".smithers/flows/release/cut-release.mjs", "1.0.0-rc.30"])
    await assert.rejects(prepareCandidate(root, { ...plan, npm: "1.0.0" }, true, run), /Expected an RC/)
  })
})
