import { Schema } from "effect"
import assert from "node:assert/strict"
import { access, mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { changelogNarrative, checkContent, renderCard } from "../release-support/content.ts"
import { commandRunner, inside } from "../release-support/io.ts"
import { operations } from "../release-support/operations.ts"
import { ContentInput, ReleaseInput } from "../release-support/schema.ts"
import {
  analysis,
  artwork,
  brief,
  contentInput,
  draft,
  evidence,
  releaseInput,
  repository,
  review
} from "./fixtures.ts"

test("inputs default to previews and bound revision plans", () => {
  assert.equal(contentInput({}, evidence.version).dryRun, true)
  assert.equal(releaseInput({}, evidence.version).dryRun, true)
  // The same checks a host's constructor applies, read through decoding for their messages.
  const content = (value: object) => Schema.decodeUnknownSync(ContentInput)({ version: evidence.version, ...value })
  const release = (value: object) => Schema.decodeUnknownSync(ReleaseInput)({ version: evidence.version, ...value })
  assert.throws(() => content({ maxRevisions: 20 }), /maxRevisions must be an integer from 0 to 3/)
  assert.throws(() => content({ minScore: 2 }), /minScore must be between 0 and 1/)
  assert.throws(() => content({ maxTweets: 0 }), /maxTweets must be an integer from 1 to 12/)
  assert.throws(() => content({ maxTweetChars: 281 }), /maxTweetChars must be an integer from 1 to 280/)
  assert.throws(() => release({ version: "1.0.0-rc.01" }), /leading zeros/)
  assert.throws(() => release({ version: "v1.0.0" }), /semver without a v prefix/)
  assert.throws(() => content({ postX: true }), /requires/)
  assert.throws(() => release({ version: "../../escape" }), /semver/)
  assert.throws(() => contentInput({ postX: true }, evidence.version))
})

test("quality checks independently reject invented evidence, missing channels and overlong tweets", () => {
  const input = contentInput({}, evidence.version)
  assert.equal(checkContent(input, evidence, analysis, draft, review).passed, true)
  const bad = { ...analysis, claims: [{ ...analysis.claims[0]!, sources: ["invented.ts"] }] }
  assert.equal(checkContent(input, evidence, bad, draft, review).passed, false)
  assert.equal(
    checkContent(input, evidence, analysis, { ...draft, changelog: { text: "", claimIds: [] } }, review).passed,
    false
  )
  assert.equal(
    checkContent(input, evidence, analysis, {
      ...draft,
      thread: { tweets: [{ ...draft.changelog, text: "漢".repeat(141) }] }
    }, review).passed,
    false
  )
  assert.match(renderCard("1.0.0", { ...analysis, title: "<script>&" }, artwork), /&lt;script&gt;&amp;/)
})

test("a release card carries its own logo and font, and long copy stays inside the frame", () => {
  const long = "Keep every completed step whose inputs did not change across edits, restarts and machines. ".repeat(4)
  const card = renderCard("1.0.0", { ...analysis, title: long, highlights: [long, long, long, long] }, artwork)
  assert.match(card, /<svg [^>]*x="96" y="88" width="280" height="72" viewBox="0 0 140 36"/)
  assert.ok(card.includes(`base64,${artwork.font.toString("base64")})`))
  // An <img> can't fetch anything, so the card may not point outside itself.
  assert.doesNotMatch(card, /(?:href|src)="|url\((?!#dots|data:)/)
  const texts = [...card.matchAll(/<text x="\d+" y="(\d+)"[^>]*>([^<]*)</g)]
  assert.ok(texts.length > 5)
  for (const [, y, text] of texts) {
    assert.ok(Number(y) <= 844, text)
    assert.ok(text!.length <= 73, text)
  }
  assert.equal(texts.filter(([, , text]) => text!.endsWith("…")).length >= 2, true)
})

test("approval binds preview bytes and each destination; retries preserve user edits", async (test) => {
  const fixture = await repository(test)
  const ops = operations({ root: fixture.root })
  const input = contentInput({ dryRun: false, publish: true }, fixture.evidence.version)
  const artifact = await ops.preview({ input, evidence: fixture.evidence, analysis, brief, draft, review })
  await assert.rejects(ops.publishFiles(artifact), /ENOENT|approval/)
  await ops.recordApproval(artifact)
  const files = await ops.publishFiles(artifact)
  assert.equal(files.length, 5)
  assert.deepEqual(await ops.publishFiles(artifact), files)
  await writeFile(join(fixture.root, files[0]!), "User edited the changelog\n")
  await assert.rejects(ops.publishFiles(artifact), /Destination changed/)
  assert.equal(await readFile(join(fixture.root, files[0]!), "utf8"), "User edited the changelog\n")
  await writeFile(join(fixture.root, artifact.directory, "thread.md"), "tampered")
  await assert.rejects(ops.verifyArtifact(artifact, true), /artifact changed/)
})

test("dry-run content cannot be promoted using an approval marker", async (test) => {
  const fixture = await repository(test)
  const ops = operations({ root: fixture.root })
  const input = contentInput({ publish: true }, fixture.evidence.version)
  const artifact = await ops.preview({ input, evidence: fixture.evidence, analysis, brief, draft, review })
  await ops.recordApproval(artifact)
  await assert.rejects(ops.publishFiles(artifact), /matching human approval/)
  await assert.rejects(access(join(fixture.root, `apps/site/src/content/docs/changelogs/${input.version}.mdx`)))
})

test("an uncertain X acknowledgement is never retried automatically", async (test) => {
  const fixture = await repository(test)
  let posts = 0
  const ops = operations({
    root: fixture.root,
    tweet: async () => {
      posts++
      throw new Error("lost acknowledgement")
    }
  })
  const input = contentInput({ dryRun: false, publish: true, postX: true }, fixture.evidence.version)
  const artifact = await ops.preview({ input, evidence: fixture.evidence, analysis, brief, draft, review })
  await ops.recordApproval(artifact)
  await assert.rejects(ops.postThread(artifact), /lost acknowledgement/)
  await assert.rejects(ops.postThread(artifact), /uncertain outcome/)
  assert.equal(posts, 1)
})

test("artifact writes reject traversal and symlink escape", async (test) => {
  const fixture = await repository(test)
  await assert.rejects(inside(fixture.root, "../outside"), /Unsafe/)
  await mkdir(join(fixture.root, ".flows"))
  await symlink("/tmp", join(fixture.root, ".flows/escape"))
  await assert.rejects(inside(fixture.root, ".flows/escape/should-not-write"), /Symlink escapes/)
})

test("the narrative update retains generated commit history and older releases", () => {
  const text =
    "# Changelog\n\n## 1.0.0 (2026-09-06)\n\nOld narrative\n\n<!-- commits:1.0.0 -->\n- a commit\n<!-- /commits:1.0.0 -->\n\n## 0.35.0 (2026-08-01)\n\nEarlier release\n"
  const updated = changelogNarrative(text, "1.0.0", "2026-09-07", "New narrative")
  assert.ok(updated.includes("New narrative"))
  assert.ok(!updated.includes("Old narrative"))
  assert.ok(updated.endsWith(text.slice(text.indexOf("<!-- commits:1.0.0 -->"))))
})

test("optional content commit includes only approved files and survives a repeated call", async (test) => {
  const fixture = await repository(test)
  const ops = operations({ root: fixture.root })
  const input = contentInput({ dryRun: false, publish: true, autoCommit: true }, fixture.evidence.version)
  const artifact = await ops.preview({ input, evidence: fixture.evidence, analysis, brief, draft, review })
  await ops.recordApproval(artifact)
  const files = await ops.publishFiles(artifact)
  await writeFile(join(fixture.root, "README.md"), "Unrelated work\n")
  await ops.commitFiles(artifact, files)
  assert.deepEqual(
    fixture.git("diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD").split("\n").sort(),
    [...files].sort()
  )
  assert.equal(fixture.git("diff", "--name-only"), "README.md")
  const sha = fixture.git("rev-parse", "HEAD")
  await ops.commitFiles(artifact, files)
  assert.equal(fixture.git("rev-parse", "HEAD"), sha)
})

test("content commit refuses an existing staged change", async (test) => {
  const fixture = await repository(test)
  const ops = operations({ root: fixture.root })
  const input = contentInput({ dryRun: false, publish: true, autoCommit: true }, fixture.evidence.version)
  const artifact = await ops.preview({ input, evidence: fixture.evidence, analysis, brief, draft, review })
  await ops.recordApproval(artifact)
  const files = await ops.publishFiles(artifact)
  await writeFile(join(fixture.root, "README.md"), "Already staged work\n")
  fixture.git("add", "README.md")
  await assert.rejects(ops.commitFiles(artifact, files), /Index contains staged/)
  assert.equal(fixture.git("diff", "--cached", "--name-only"), "README.md")
})

test("direct publication cannot bypass the feature documentation gate", async (test) => {
  const fixture = await repository(test)
  const ops = operations({
    root: fixture.root,
    run: async () => {
      throw new Error("must stop before commands")
    }
  })
  const input = releaseInput({ phase: "publish", requireContentApproval: false }, fixture.evidence.version)
  await assert.rejects(
    ops.validate({
      input,
      evidence: fixture.evidence,
      audit: { passed: false, missing: ["migration guide"], explanation: "Missing docs" }
    }),
    /Feature documentation gate failed/
  )
})

test("command failures retain stdout registry codes and redact credentials from both streams", async (test) => {
  const fixture = await repository(test)
  await assert.rejects(
    commandRunner(fixture.root)(process.execPath, [
      "-e",
      "process.stdout.write(\"ERR_PNPM_FETCH_404 \" + process.env.RELEASE_TEST_SECRET); process.stderr.write(\"diagnostic \" + process.env.RELEASE_TEST_SECRET); process.exitCode = 1"
    ], {
      env: { RELEASE_TEST_SECRET: "fake-secret-for-redaction-test" }
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /ERR_PNPM_FETCH_404/)
      assert.match(error.message, /diagnostic <redacted>/)
      assert.ok(!error.message.includes("fake-secret-for-redaction-test"))
      return true
    }
  )
})
