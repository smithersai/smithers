/** Exercise the archived runner and a real, separately installed release against the same checkout and cache. */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const [installation] = process.argv.slice(2)
if (!installation) throw new Error("Pass the prefix of a clean npm installation")
const full = resolve(installation)
const pack = fileURLToPath(new URL("../../scripts/stage-ci-runner.mjs", import.meta.url))
const root = mkdtempSync(join(tmpdir(), "runner-check-"))
const repo = join(root, "repo")
const lean = join(root, "lean")
const env = {
  HOME: root,
  PATH: process.env.PATH,
  CI: "true",
  GITHUB_EVENT_NAME: "push",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  SMTHRS_MACHINES: join(root, "machines")
}
const run = (bin, args, expected = 0) => {
  const result = spawnSync(bin, args, { cwd: repo, env, encoding: "utf8", timeout: 120_000 })
  if (result.error) throw result.error
  assert.equal(result.status, expected, result.stderr + result.stdout)
  return result
}
const node = (args, status) => run(process.execPath, args, status)
const cli = (prefix, name) => join(prefix, "node_modules", ".bin", name)
const apply = (prefix, flags = [], status = 0) => node([cli(prefix, "smithers-ci"), "apply", ...flags], status)
const execute = (prefix, status = 0) =>
  node([cli(prefix, "smthrs"), "ci", "//...", "--cache-dir", join(root, "cache"), "--format", "json"], status)
const check = (prefix, expected) => {
  const report = JSON.parse(execute(prefix).stdout)
  assert.equal(report.recorder.name, "smthrs-observe")
  assert.equal(report.results.length, 1)
  const { label, status, key } = report.results[0]
  assert.equal(status, expected)
  assert.ok(label && key)
  return { label, key }
}

try {
  mkdirSync(join(repo, ".github/workflows"), { recursive: true })
  mkdirSync(lean)
  const archive = join(root, "runner.tar.gz")
  const linked = join(root, "linked")
  mkdirSync(linked)
  symlinkSync(join(full, "node_modules"), join(linked, "node_modules"))
  assert.match(node([pack, linked, archive], 1).stderr, /Linked input/)
  assert.equal(existsSync(archive), false)
  const first = JSON.parse(node([pack, full, archive]).stdout)
  const second = JSON.parse(node([pack, full, archive + ".again"]).stdout)
  assert.deepEqual(first, second)
  assert.match(node([pack, full, archive], 1).stderr, /already exists/)
  assert.equal(createHash("sha256").update(readFileSync(archive)).digest("hex"), first.sha256)
  run("tar", ["-xzf", archive, "-C", lean])
  assert.equal(existsSync(join(lean, "node_modules/@anthropic-ai")), false)
  assert.equal(existsSync(join(lean, "node_modules/@smthrs/cli/dist/bundle")), false)
  for (const name of ["smithers-ci", "smthrs"]) {
    assert.equal(node([cli(lean, name), "--version"]).stdout.trim(), first.version)
  }

  const input = join(repo, "input")
  writeFileSync(input, "ok\n")
  writeFileSync(join(repo, ".github/workflows/test.yml"), `name: test
on: [push]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: |
          test "$(cat input)" = ok || { echo rejected-$(cat input) >&2; exit 1; }
`)
  run("git", ["init", "--quiet"])
  run("git", ["add", "."])
  run("git", ["-c", "user.name=Runner", "-c", "user.email=runner@example.invalid", "commit", "-qm", "input"])
  apply(full)
  const drift = () => apply(lean, ["--check"])
  assert.equal(drift().stdout, apply(full, ["--check"]).stdout)
  const workspace = join(repo, ".smithers/WORKSPACE.smithers")
  const saved = readFileSync(workspace, "utf8")
  writeFileSync(workspace, saved + "\n// stale\n")
  assert.equal(apply(lean, ["--check"], 1).stdout, apply(full, ["--check"], 1).stdout)
  writeFileSync(workspace, saved)
  const cold = check(lean, "ran")
  assert.deepEqual(check(full, "hit"), cold)
  writeFileSync(input, "negative-control\n")
  for (const prefix of [lean, full]) {
    const failed = execute(prefix, 1)
    assert.equal(JSON.parse(failed.stdout).code, "targets_failed")
    assert.match(failed.stderr, /rejected-negative-control/)
  }
  writeFileSync(input, "ok\n")
  assert.deepEqual(check(lean, "hit"), cold)
  console.log(JSON.stringify({ version: first.version, sha256: first.sha256, bytes: first.bytes, ...cold }))
} finally {
  rmSync(root, { recursive: true, force: true })
}
