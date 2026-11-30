// Run inside the shipped Linux image as its ordinary uid1000 user.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { once } from "node:events"
const run = promisify(execFile)
assert.equal(process.getuid(), 1000)
const root = await mkdtemp("/s/hook-native-")
const repo = root + "/repo"
const hook = "/usr/local/share/smithers-hooks/post-commit"
await mkdir(repo)
const jj = (...args) =>
  run("jj", ["--config", "user.name=Native Test", "--config", "user.email=native@example.invalid", ...args], {
    cwd: repo,
  })
const requests = []
const ctl = createServer(async (req, res) => {
  let body = ""
  for await (const chunk of req) body += chunk
  requests.push({ path: req.url, body: JSON.parse(body) })
  res.writeHead(409, { "content-type": "application/json" })
  res.end('{"error":"git_tree_mismatch"}')
})
ctl.listen(7781, "127.0.0.1")
await once(ctl, "listening")
try {
  await jj("git", "init", "--colocate", ".")
  await writeFile(repo + "/tracked", "committed fixture\n")
  await jj("describe", "-m", "actual committed subject")
  await jj("new")
  const options = {
    cwd: repo,
    env: {
      ...process.env,
      SMITHERS_TOKEN: "must-not-be-used",
      SMITHERS_HUB_URL: "http://127.0.0.1:7781/public-app",
      SMITHERS_SANDBOX_ID: "must-not-be-used",
      SFS_CTL_URL: "http://example.invalid",
      SFS_CTL_TOKEN: "must-not-be-used",
    },
  }
  const failure = await run("bash", [hook], options).then(
    () => assert.fail("mismatch must fail"),
    (error) => error,
  )
  assert.equal(failure.code, 1)
  assert.match(failure.stderr, /local Git commit still exists/)
  assert.doesNotMatch(failure.stderr, /must-not-be-used/)
  if (process.env.SFS_EXPECT_OLD_CLI === "1") {
    assert.equal(requests.length, 0, "old CLI must never receive a commit request")
  } else {
    assert.equal(requests.length, 1)
    assert.equal(requests[0].path, `/ctl/commit-verified/${root.slice(3)}/repo`)
    assert.equal(requests[0].body.message, "actual committed subject")
    assert.match(requests[0].body.expectedGitTreeOid, /^[a-f0-9]{40}$/)
    await mkdir(repo + "/nested")
    await assert.rejects(run("bash", [hook], { ...options, cwd: repo + "/nested" }), { code: 1 })
    assert.equal(requests.length, 2, "subdirectory uses same scoped repository")
    const outside = await run("bash", [hook], { ...options, cwd: "/workspace" })
    assert.equal(outside.stderr, "")
    assert.equal(requests.length, 2, "ordinary workspace has no CitC side effect")
  }
  assert.match(
    (await jj("log", "--no-graph", "-r", "@-", "-T", "description")).stdout,
    /actual committed subject/,
  )
  console.log(
    "Installed hook + native CLI: canonical jj-created Git subject/tree, scoped subdirectory, explicit mismatch, local commit retained, no app callback/credentials verified.",
  )
} finally {
  await new Promise((resolve) => ctl.close(resolve))
  await rm(root, { recursive: true, force: true })
}
